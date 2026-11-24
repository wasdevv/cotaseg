import { createDb } from "@cotaseg/database";
import { buildProviders } from "@cotaseg/providers";
import { startWorker } from "./index";

const worker = await startWorker({
  db: createDb(),
  amqpUrl: process.env.AMQP_URL!,
  providers: buildProviders(process.env.SIM_URL!),
  concurrency: Number(process.env.WORKER_CONCURRENCY ?? 10),
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    await worker.stop();
    process.exit(0);
  });
}
