import amqp from "amqplib";
import pino from "pino";
import type { ProviderJob } from "@cotaseg/contracts";
import type { PrismaClient } from "@cotaseg/database";
import { CircuitBreaker, type InsuranceProvider } from "@cotaseg/providers";
import { relayBatch } from "./outbox-relay";
import { processJob } from "./process-job";
import { JOB_QUEUE, assertTopology } from "./topology";

export interface WorkerOptions {
  db: PrismaClient;
  amqpUrl: string;
  providers: Map<string, InsuranceProvider>;
  retryDelaysMs?: number[];
  timeoutMs?: number;
  /** Mensagens em voo por processo — o controle de concorrência contra as seguradoras. */
  concurrency?: number;
  relayIntervalMs?: number;
  breaker?: () => CircuitBreaker;
  logLevel?: string;
}

export async function startWorker(o: WorkerOptions) {
  const log = pino({ level: o.logLevel ?? process.env.LOG_LEVEL ?? "info", base: { svc: "worker" } });
  const retryDelaysMs = o.retryDelaysMs ?? [1_000, 4_000, 16_000];
  const conn = await amqp.connect(o.amqpUrl);
  const relayCh = await conn.createConfirmChannel();
  const jobCh = await conn.createConfirmChannel();
  await assertTopology(jobCh, retryDelaysMs);
  await jobCh.prefetch(o.concurrency ?? 10);

  const breakers = new Map<string, CircuitBreaker>();
  if (o.breaker) for (const code of o.providers.keys()) breakers.set(code, o.breaker());

  const deps = {
    db: o.db,
    ch: jobCh,
    providers: o.providers,
    breakers,
    retryDelaysMs,
    timeoutMs: o.timeoutMs ?? 3_000,
    log,
  };

  const { consumerTag } = await jobCh.consume(JOB_QUEUE, async (msg) => {
    if (!msg) return;
    let job: ProviderJob;
    try {
      job = JSON.parse(msg.content.toString());
    } catch {
      log.error("mensagem ilegível rejeitada");
      return jobCh.nack(msg, false, false);
    }
    try {
      await processJob(job, deps);
      jobCh.ack(msg);
    } catch (err) {
      // Erro nosso (banco fora, etc.): devolve para a fila em vez de perder a mensagem.
      log.error({ err, job }, "falha ao processar, devolvendo à fila");
      setTimeout(() => jobCh.nack(msg, false, true), 1_000);
    }
  });

  let stopped = false;
  const relayLoop = (async () => {
    while (!stopped) {
      try {
        const n = await relayBatch(o.db, relayCh);
        if (n > 0) log.debug({ n }, "outbox publicado");
        else await Bun.sleep(o.relayIntervalMs ?? 200);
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
      await jobCh.cancel(consumerTag);
      await relayLoop;
      await conn.close();
    },
  };
}
