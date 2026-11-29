import { createDb } from "@cotaseg/database";
import { initSentry, initTracing } from "@cotaseg/observability";
import { buildProviders } from "@cotaseg/providers";
import { startWorker } from "./index";

const num = (v: string | undefined) => (v ? Number(v) : undefined);

initSentry("worker");
initTracing("cotaseg-worker");
const worker = await startWorker({
  db: createDb(),
  amqpUrl: process.env.AMQP_URL!,
  providers: buildProviders(process.env.SIM_URL!),
  concurrency: num(process.env.WORKER_CONCURRENCY) ?? 10,
  retryDelaysMs: process.env.RETRY_DELAYS_MS?.split(",").map(Number),
  billingIntervalMs: num(process.env.BILLING_INTERVAL_MS),
  reconcileAfterMs: num(process.env.RECONCILE_AFTER_MS),
  metricsPort: num(process.env.WORKER_METRICS_PORT) ?? 9464,
  redisUrl: process.env.REDIS_URL,
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    await worker.stop();
    process.exit(0);
  });
}
