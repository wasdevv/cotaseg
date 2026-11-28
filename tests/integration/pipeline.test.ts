import { describe, expect, test } from "bun:test";
import { queues } from "../../apps/worker/src/topology";
import { db, quotePayload, waitFor } from "../helpers";
import { RETRY_DELAYS, completedQuote as completed, createQuote as create, useStack } from "../stack";

/**
 * Ponta a ponta com peças reais: API → Postgres (outbox) → relay → RabbitMQ → worker →
 * seguradoras simuladas por HTTP → Postgres.
 */
const stack = useStack();
const { sim, api, mailer } = stack;
const Q = queues("quote");
const createQuote = (body = quotePayload()) => create(api, body);
const byCode = (q: Awaited<ReturnType<typeof completed>>) => Object.fromEntries(q.results.map((r) => [r.provider.code, r]));

test("caminho feliz: as três seguradoras cotam e a cotação conclui", async () => {
  const q = await completed(await createQuote());
  const metrics = stack.worker!.registry.render();
  expect(metrics).toContain('provider_calls_total{provider="atlas",outcome="quoted"} 1');
  expect(metrics).toContain('jobs_total{kind="quote",outcome="ok"} 3');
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
    const { messageCount } = await stack.ch!.checkQueue(Q.dlq);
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
  expect(await stack.worker!.breakers.get("cobalto")!.state()).toBe("OPEN");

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
  stack.ch!.sendToQueue(Q.main, Buffer.from(JSON.stringify({ resultId: atlas.id, quoteId: id, providerCode: "atlas", attempt: 1 })));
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

describe("worker com circuito no Redis", () => {
  test("seguradora fora do ar abre o circuito compartilhado, visível para qualquer outro worker", async () => {
    const { RedisClient } = await import("bun");
    const { redisBreaker } = await import("@cotaseg/providers");
    const { startWorker } = await import("../../apps/worker/src/index");
    const { buildProviders } = await import("@cotaseg/providers");
    const redis = new RedisClient(process.env.REDIS_URL ?? "redis://localhost:6379");
    const keys = (await redis.send("KEYS", ["cotaseg:cb:*"])) as string[];
    if (keys.length) await redis.send("DEL", keys);

    await stack.worker!.stop();
    stack.worker = await startWorker({
      db,
      amqpUrl: process.env.AMQP_URL ?? "amqp://guest:guest@localhost:5672",
      providers: buildProviders(sim.url),
      retryDelaysMs: RETRY_DELAYS,
      timeoutMs: 1_500,
      relayIntervalMs: 20,
      logLevel: "silent",
      mailer,
      redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
    });
    await sim.chaos({ provider: "cobalto", down: true });
    // Padrão do breaker: abre com 5 falhas; 2 cotações × 4 tentativas passam disso.
    await completed(await createQuote());
    await completed(await createQuote(quotePayload({ coverages: ["GLASS"] })));

    const otherWorker = redisBreaker(redis, "cobalto");
    expect(await otherWorker.state()).toBe("OPEN");
    redis.close();
  });
});
