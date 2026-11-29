import { afterAll, beforeAll, beforeEach } from "bun:test";
import amqp from "amqplib";
import { GatewayClient } from "@cotaseg/billing";
import { buildProviders, CircuitBreaker, memoryBreaker } from "@cotaseg/providers";
import { MemoryMailer } from "../apps/worker/src/mailer";
import { startWorker, type WorkerOptions } from "../apps/worker/src/index";
import { KINDS, queues } from "../apps/worker/src/topology";
import { AMQP_URL, client, db, makeApp, quotePayload, resetDb, startSim, waitFor } from "./helpers";

export const RETRY_DELAYS = [50, 100, 200];

/**
 * Pilha real para testes de ponta a ponta: API (app.handle), Postgres, relay + worker,
 * RabbitMQ e seguradoras simuladas por HTTP. Delays de retry encurtados.
 * Registra os hooks do arquivo de teste que a chama.
 */
export function useStack(extra: Partial<WorkerOptions> = {}) {
  const sim = startSim();
  const app = makeApp();
  // A API escuta numa porta de verdade só para o gateway simulado conseguir entregar webhooks.
  const server = app.listen(0);
  const apiUrl = `http://localhost:${server.server!.port}`;
  const api = client(app);
  const mailer = new MemoryMailer();
  const s = {
    apiUrl,
    sim,
    app,
    api,
    mailer,
    worker: null as Awaited<ReturnType<typeof startWorker>> | null,
    ch: null as amqp.Channel | null,
    conn: null as amqp.ChannelModel | null,
  };

  beforeAll(async () => {
    s.conn = await amqp.connect(AMQP_URL);
    s.ch = await s.conn.createChannel();
  });

  beforeEach(async () => {
    await s.worker?.stop();
    await resetDb();
    await sim.reset();
    s.worker = await startWorker({
      db,
      amqpUrl: AMQP_URL,
      providers: buildProviders(sim.url),
      retryDelaysMs: RETRY_DELAYS,
      timeoutMs: 1_500,
      relayIntervalMs: 20,
      breaker: () => memoryBreaker(new CircuitBreaker(4, 60_000)),
      logLevel: "silent",
      mailer,
      gateway: new GatewayClient(sim.url, 2_000),
      webhookUrl: `${apiUrl}/webhooks/gateway`,
      billingIntervalMs: 50,
      reconcileAfterMs: 400,
      ...extra,
    });
    for (const k of KINDS) for (const q of [queues(k).main, queues(k).dlq, ...RETRY_DELAYS.map(queues(k).retry)]) await s.ch!.purgeQueue(q);
  });

  afterAll(async () => {
    await s.worker?.stop();
    await s.conn?.close();
    sim.stop();
    server.stop();
  });

  return s;
}

export async function createQuote(api: ReturnType<typeof client>, body = quotePayload(), email = "ana@t.dev") {
  const token = await api.token(email);
  const res = await api.req("POST", "/quotes", { token, key: crypto.randomUUID(), body });
  return ((await res.json()) as { id: string }).id;
}

export const completedQuote = (id: string) =>
  waitFor(async () => {
    const q = await db.quote.findUnique({ where: { id }, include: { results: { include: { provider: true } } } });
    return q?.status === "COMPLETED" ? q : null;
  });
