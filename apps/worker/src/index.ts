import amqp from "amqplib";
import pino from "pino";
import type { PrismaClient } from "@cotaseg/database";
import { CircuitBreaker, type InsuranceProvider } from "@cotaseg/providers";
import { emailHandler } from "./handlers/email";
import { policyHandler } from "./handlers/policy";
import { quoteHandler } from "./handlers/quote";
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
  breaker?: () => CircuitBreaker;
  logLevel?: string;
  mailer?: Mailer;
}

export async function startWorker(o: WorkerOptions) {
  const log = pino({ level: o.logLevel ?? process.env.LOG_LEVEL ?? "info", base: { svc: "worker" } });
  const retryDelaysMs = o.retryDelaysMs ?? [1_000, 4_000, 16_000];
  const conn = await amqp.connect(o.amqpUrl);
  const relayCh = await conn.createConfirmChannel();
  const setupCh = await conn.createConfirmChannel();
  await assertTopology(setupCh, retryDelaysMs);

  const breakers = new Map<string, CircuitBreaker>();
  const handlers: JobHandler<any>[] = [
    quoteHandler({
      db: o.db,
      providers: o.providers,
      breakers,
      defaultTimeoutMs: o.timeoutMs ?? 3_000,
      newBreaker: o.breaker ?? (() => new CircuitBreaker()),
    }),
    policyHandler({ db: o.db, providers: o.providers, timeoutMs: o.timeoutMs ?? 3_000 }),
    emailHandler(o.db, o.mailer ?? mailerFromEnv(log)),
  ];

  // Um canal por fila: o prefetch é por canal, então cada tipo de job tem o seu teto.
  const consumers: { ch: amqp.ConfirmChannel; tag: string }[] = [];
  const inflight = new Set<Promise<unknown>>();
  for (const h of handlers) {
    const ch = await conn.createConfirmChannel();
    await ch.prefetch(o.concurrency ?? 10);
    consumers.push({ ch, tag: await consume(ch, h, retryDelaysMs, log, inflight) });
  }

  let stopped = false;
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

  log.info({ retryDelaysMs, concurrency: o.concurrency ?? 10 }, "worker iniciado");
  return {
    breakers,
    async stop() {
      stopped = true;
      for (const c of consumers) await c.ch.cancel(c.tag);
      await relayLoop;
      await Promise.allSettled([...inflight]);
      await conn.close();
    },
  };
}
