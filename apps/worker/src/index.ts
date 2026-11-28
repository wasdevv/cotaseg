import amqp from "amqplib";
import type { PrismaClient } from "@cotaseg/database";
import { createLogger, Registry } from "@cotaseg/observability";
import { RedisClient } from "bun";
import { CircuitBreaker, memoryBreaker, redisBreaker, type Breaker, type InsuranceProvider } from "@cotaseg/providers";
import { GatewayClient } from "@cotaseg/billing";
import { emailHandler } from "./handlers/email";
import { cancelOpenInstallments, createInstallments, paymentHandler, reconcile, scheduleDueCharges } from "./handlers/payment";
import { policyHandler } from "./handlers/policy";
import { quoteHandler } from "./handlers/quote";
import { connectWithRetry } from "./connect";
import { mailerFromEnv, type Mailer } from "./mailer";
import { relayBatch } from "./outbox-relay";
import { consume, type JobHandler } from "./runner";
import { assertTopology } from "./topology";

export interface WorkerOptions {
  db: PrismaClient;
  amqpUrl: string;
  providers: Map<string, InsuranceProvider>;
  retryDelaysMs?: number[];
  timeoutMs?: number;
  /** Mensagens em voo por fila e processo — o teto de chamadas simultâneas às seguradoras. */
  concurrency?: number;
  relayIntervalMs?: number;
  /** Circuito por seguradora. Padrão: compartilhado no Redis se houver redisUrl, senão local. */
  breaker?: (provider: string) => Breaker;
  /** Redis para o estado compartilhado entre workers (circuit breaker). */
  redisUrl?: string;
  logLevel?: string;
  mailer?: Mailer;
  gateway?: GatewayClient;
  /** URL pública do webhook da API, enviada ao gateway em cada cobrança. */
  webhookUrl?: string;
  billingIntervalMs?: number;
  /** Depois de quanto tempo sem webhook a cobrança é consultada direto no gateway. */
  reconcileAfterMs?: number;
  /** Porta do GET /metrics do worker; omitida = sem servidor de métricas. */
  metricsPort?: number;
  /**
   * Chamado se a conexão com o broker cair sem stop(). O padrão é sair com código 1: o
   * orquestrador (ECS, compose com restart) sobe outro processo, que reconecta do zero.
   * Ficar vivo sem conexão seria pior — o processo parece saudável e não consome nada.
   */
  onConnectionLost?: (err?: Error) => void;
}

export async function startWorker(o: WorkerOptions) {
  const log = createLogger("worker", o.logLevel);
  const registry = new Registry();
  const jobs = registry.counter("jobs_total", "Jobs processados por tipo e desfecho");
  const jobSeconds = registry.histogram("job_duration_seconds", "Duração dos jobs");
  const providerCalls = registry.counter("provider_calls_total", "Chamadas às seguradoras por desfecho");
  const providerSeconds = registry.histogram("provider_call_duration_seconds", "Latência das seguradoras");
  const circuit = registry.gauge("circuit_state", "Circuito por seguradora: 0 fechado, 1 meio-aberto, 2 aberto");
  const outboxBacklog = registry.gauge("outbox_backlog", "Eventos do outbox ainda não publicados");
  const retryDelaysMs = o.retryDelaysMs ?? [1_000, 4_000, 16_000];
  const conn = await connectWithRetry(o.amqpUrl, log);
  let stopped = false;
  const lost = (err?: Error) => {
    if (stopped) return;
    stopped = true;
    log.fatal({ err }, "conexão com o RabbitMQ perdida");
    (o.onConnectionLost ?? (() => process.exit(1)))(err);
  };
  conn.on("error", (err: Error) => log.error({ err }, "erro na conexão com o RabbitMQ"));
  conn.on("close", (err?: Error) => lost(err));
  const relayCh = await conn.createConfirmChannel();
  const setupCh = await conn.createConfirmChannel();
  await assertTopology(setupCh, retryDelaysMs);

  const breakers = new Map<string, Breaker>();
  const redis = o.redisUrl ? new RedisClient(o.redisUrl) : null;
  let redisErrorLogged = 0;
  const newBreaker =
    o.breaker ??
    (redis
      ? (provider: string) =>
          redisBreaker(redis, provider, {
            onRedisError: (err) => {
              // Uma linha por minuto no máximo: Redis fora não pode afogar o log.
              if (Date.now() - redisErrorLogged > 60_000) {
                redisErrorLogged = Date.now();
                log.error({ err }, "Redis indisponível; circuito local até voltar");
              }
            },
          })
      : () => memoryBreaker(new CircuitBreaker()));
  const gateway = o.gateway ?? new GatewayClient(process.env.GATEWAY_URL ?? "http://localhost:4100");
  const handlers: JobHandler<any>[] = [
    quoteHandler({
      db: o.db,
      providers: o.providers,
      breakers,
      defaultTimeoutMs: o.timeoutMs ?? 3_000,
      newBreaker,
      observe: (provider, outcome, ms) => {
        providerCalls.inc({ provider, outcome });
        if (outcome !== "circuit_open") providerSeconds.observe(ms / 1000, { provider });
      },
    }),
    policyHandler({
      db: o.db,
      providers: o.providers,
      timeoutMs: o.timeoutMs ?? 3_000,
      onIssued: createInstallments,
      onCancelled: cancelOpenInstallments,
    }),
    paymentHandler(o.db, gateway, o.webhookUrl ?? process.env.GATEWAY_WEBHOOK_URL ?? "http://localhost:4000/webhooks/gateway"),
    emailHandler(o.db, o.mailer ?? mailerFromEnv(log)),
  ];

  // Um canal por fila: o prefetch é por canal, então cada tipo de job tem o seu teto.
  const consumers: { ch: amqp.ConfirmChannel; tag: string }[] = [];
  const inflight = new Set<Promise<unknown>>();
  for (const h of handlers) {
    const ch = await conn.createConfirmChannel();
    await ch.prefetch(o.concurrency ?? 10);
    consumers.push({ ch, tag: await consume(ch, h, retryDelaysMs, log, inflight, (kind, outcome, seconds) => {
        jobs.inc({ kind, outcome });
        jobSeconds.observe(seconds, { kind });
      }),
    });
  }

  const relayLoop = (async () => {
    while (!stopped) {
      try {
        const n = await relayBatch(o.db, relayCh);
        if (n === 0) await Bun.sleep(o.relayIntervalMs ?? 200);
      } catch (err) {
        log.error({ err }, "relay do outbox falhou");
        await Bun.sleep(1_000);
      }
    }
  })();

  // Agendador de cobranças e conciliação: um laço só, em intervalo fixo.
  const billingLoop = (async () => {
    while (!stopped) {
      try {
        await scheduleDueCharges(o.db);
        await reconcile(o.db, gateway, o.reconcileAfterMs ?? 120_000, log);
        outboxBacklog.set(await o.db.outboxEvent.count({ where: { publishedAt: null } }));
        for (const [provider, b] of breakers) circuit.set({ CLOSED: 0, HALF_OPEN: 1, OPEN: 2 }[await b.state()], { provider });
      } catch (err) {
        log.error({ err }, "laço de cobrança falhou");
      }
      await Bun.sleep(o.billingIntervalMs ?? 5_000);
    }
  })();

  const metricsServer =
    o.metricsPort === undefined
      ? null
      : Bun.serve({
          port: o.metricsPort,
          fetch: (req) =>
            new URL(req.url).pathname === "/metrics"
              ? new Response(registry.render(), { headers: { "content-type": "text/plain; version=0.0.4" } })
              : new Response("ok"),
        });

  log.info({ retryDelaysMs, concurrency: o.concurrency ?? 10 }, "worker iniciado");
  return {
    breakers,
    registry,
    async stop() {
      if (stopped) return;
      stopped = true;
      for (const c of consumers) await c.ch.cancel(c.tag);
      await relayLoop;
      await billingLoop;
      await Promise.allSettled([...inflight]);
      metricsServer?.stop();
      redis?.close();
      await conn.close();
    },
  };
}
