import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import amqp from "amqplib";
import { buildProviders, CircuitBreaker } from "@cotaseg/providers";
import { startWorker } from "../../apps/worker/src/index";
import { KINDS, queues } from "../../apps/worker/src/topology";

const Q = queues("quote");
import { AMQP_URL, client, db, makeApp, quotePayload, resetDb, startSim, waitFor } from "../helpers";
import { MemoryMailer } from "../../apps/worker/src/mailer";

/**
 * Ponta a ponta com peças reais: API → Postgres (outbox) → relay → RabbitMQ → worker →
 * seguradoras simuladas por HTTP → Postgres. Delays de retry encurtados para o teste.
 */
const RETRY_DELAYS = [50, 100, 200];
const sim = startSim();
const app = makeApp();
const api = client(app);
export const mailer = new MemoryMailer();
let worker: Awaited<ReturnType<typeof startWorker>>;
let conn: amqp.ChannelModel;
let ch: amqp.Channel;

async function purge() {
  for (const k of KINDS) for (const q of [queues(k).main, queues(k).dlq, ...RETRY_DELAYS.map(queues(k).retry)]) await ch.purgeQueue(q);
}

async function startFreshWorker() {
  worker = await startWorker({
    db,
    amqpUrl: AMQP_URL,
    providers: buildProviders(sim.url),
    retryDelaysMs: RETRY_DELAYS,
    timeoutMs: 1_500,
    relayIntervalMs: 20,
    breaker: () => new CircuitBreaker(4, 60_000),
    logLevel: "silent",
    mailer,
  });
}

async function createQuote(body = quotePayload()) {
  const token = await api.token("ana@t.dev");
  const res = await api.req("POST", "/quotes", { token, key: crypto.randomUUID(), body });
  return ((await res.json()) as { id: string }).id;
}

const completed = (id: string) =>
  waitFor(async () => {
    const q = await db.quote.findUnique({ where: { id }, include: { results: { include: { provider: true } } } });
    return q?.status === "COMPLETED" ? q : null;
  });

const byCode = (q: Awaited<ReturnType<typeof completed>>) =>
  Object.fromEntries(q.results.map((r) => [r.provider.code, r]));

beforeAll(async () => {
  conn = await amqp.connect(AMQP_URL);
  ch = await conn.createChannel();
});

beforeEach(async () => {
  await worker?.stop();
  await resetDb();
  await sim.reset();
  await startFreshWorker();
  await purge();
});

afterAll(async () => {
  await worker?.stop();
  await conn.close();
  sim.stop();
});

test("caminho feliz: as três seguradoras cotam e a cotação conclui", async () => {
  const q = await completed(await createQuote());
  const r = byCode(q);
  for (const code of ["atlas", "boreal", "cobalto"]) {
    expect(r[code]!.status).toBe("QUOTED");
    expect(r[code]!.premiumCents).toBeGreaterThan(0);
    expect(r[code]!.attempts).toBe(1);
  }
  expect(await db.outboxEvent.count({ where: { publishedAt: null } })).toBe(0);
});

test("seguradora fora do ar não impede as outras; esgota retries e vai para a DLQ", async () => {
  await sim.chaos({ provider: "cobalto", down: true });
  const q = await completed(await createQuote());
  const r = byCode(q);

  expect(r.atlas!.status).toBe("QUOTED");
  expect(r.boreal!.status).toBe("QUOTED");
  expect(r.cobalto!.status).toBe("FAILED");
  expect(r.cobalto!.attempts).toBe(RETRY_DELAYS.length + 1);
  expect(r.cobalto!.error).toBe("HTTP 503");

  const dlq = await waitFor(async () => {
    const { messageCount } = await ch.checkQueue(Q.dlq);
    return messageCount === 1 ? messageCount : null;
  });
  expect(dlq).toBe(1);
  expect(await db.quoteEvent.count({ where: { quoteId: q.id, type: "provider.retry" } })).toBe(RETRY_DELAYS.length);
});

test("falha transitória que se recupera no retry termina QUOTED", async () => {
  await sim.chaos({ provider: "atlas", down: true });
  const id = await createQuote();
  await waitFor(async () => (await db.quoteResult.findFirst({ where: { quoteId: id, provider: { code: "atlas" }, status: "RETRYING" } })) ?? null);
  await sim.chaos({ provider: "atlas", down: false });

  const r = byCode(await completed(id));
  expect(r.atlas!.status).toBe("QUOTED");
  expect(r.atlas!.attempts).toBeGreaterThan(1);
});

test("timeout por seguradora: a lenta falha sem segurar as outras", async () => {
  await sim.chaos({ provider: "boreal", extraLatencyMs: 2_000 });
  const started = Date.now();
  const r = byCode(await completed(await createQuote()));
  expect(r.boreal!.status).toBe("FAILED");
  expect(r.boreal!.error).toBe("timeout");
  expect(r.atlas!.status).toBe("QUOTED");
  // 4 tentativas × 1,5 s de timeout + backoff, com folga — e não 4 × 2,7 s.
  expect(Date.now() - started).toBeLessThan(9_000);
}, 15_000);

test("circuito aberto: depois de 4 falhas seguidas, a cotação seguinte nem chama a seguradora", async () => {
  await sim.chaos({ provider: "cobalto", down: true });
  await completed(await createQuote()); // 4 falhas → circuito abre na 4ª
  expect(worker.breakers.get("cobalto")!.current).toBe("OPEN");

  const r = byCode(await completed(await createQuote(quotePayload({ coverages: ["GLASS"] }))));
  expect(r.cobalto!.status).toBe("UNAVAILABLE");
  expect(r.cobalto!.error).toBe("circuito aberto");
  expect(r.cobalto!.attempts).toBe(0);
  expect(r.atlas!.status).toBe("QUOTED");
});

test("mensagem entregue em dobro não processa duas vezes", async () => {
  const id = await createQuote();
  const q = await completed(id);
  const atlas = byCode(q).atlas!;
  const eventsBefore = await db.quoteEvent.count({ where: { quoteId: id } });

  // Simula redelivery do broker: a mesma mensagem da 1ª tentativa chega de novo.
  ch.sendToQueue(Q.main, Buffer.from(JSON.stringify({ resultId: atlas.id, quoteId: id, providerCode: "atlas", attempt: 1 })));
  await Bun.sleep(300);

  expect(await db.quoteEvent.count({ where: { quoteId: id } })).toBe(eventsBefore);
  expect((await db.quoteResult.findUnique({ where: { id: atlas.id } }))!.premiumCents).toBe(atlas.premiumCents);
});

describe("recusa", () => {
  test("Boreal recusa carro de aplicativo: DECLINED com motivo, sem retry", async () => {
    const payload = quotePayload({ vehicle: { model: "Onix", year: 2021, usage: "RIDESHARE" } });
    const r = byCode(await completed(await createQuote(payload)));
    expect(r.boreal!.status).toBe("DECLINED");
    expect(r.boreal!.attempts).toBe(1);
    expect(r.boreal!.error).toContain("aplicativo");
  });
});

test("e-mail enfileirado no outbox é enviado pelo worker e marcado SENT", async () => {
  await api.req("POST", "/auth/password/forgot", { body: { email: "ana@t.dev" } });
  const email = await waitFor(async () => {
    const e = await db.email.findFirst();
    return e?.status === "SENT" ? e : null;
  });
  expect(email.providerMessageId).toStartWith("dev-");
  expect(mailer.sent.at(-1)!.to).toBe("ana@t.dev");
});
