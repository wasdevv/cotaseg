import { beforeEach, describe, expect, test } from "bun:test";
import { toCsv } from "../../apps/api/src/routes/dashboard";
import { client, cpf, db, makeApp, resetDb } from "../helpers";

const app = makeApp();
const { req, token, login } = client(app);

/**
 * Carteira fixa gravada direto no banco: os números do painel precisam ser conferidos
 * contra valores conhecidos, não contra o que o próprio código calcula.
 */
async function seedPortfolio() {
  const [ana, bruno] = await Promise.all([db.user.findUniqueOrThrow({ where: { email: "ana@t.dev" } }), db.user.findUniqueOrThrow({ where: { email: "bruno@t.dev" } })]);
  const providers = Object.fromEntries((await db.insuranceProvider.findMany()).map((p) => [p.code, p]));
  const today = new Date(new Date().toISOString().slice(0, 10));

  async function quote(broker: typeof ana, base: string, results: [string, "QUOTED" | "FAILED" | "DECLINED", number | null, number | null][], status: "PROCESSING" | "COMPLETED" = "COMPLETED") {
    const customer = await db.customer.upsert({
      where: { brokerId_cpf: { brokerId: broker.id, cpf: cpf(base) } },
      update: {},
      create: { brokerId: broker.id, name: `Cliente ${base}`, cpf: cpf(base), birthDate: new Date("1990-01-01"), cep: "01310100" },
    });
    return db.quote.create({
      data: {
        brokerId: broker.id,
        customerId: customer.id,
        status,
        idempotencyKey: crypto.randomUUID(),
        requestHash: "0".repeat(64),
        request: { vehicle: { model: "X", year: 2020, usage: "PERSONAL" }, coverages: ["COLLISION"] },
        results: { create: results.map(([code, st, premium, latency]) => ({ providerId: providers[code]!.id, status: st, premiumCents: premium, installments: premium ? 10 : null, latencyMs: latency })) },
      },
      include: { results: true },
    });
  }

  async function policy(q: Awaited<ReturnType<typeof quote>>, code: string, status: "ACTIVE" | "CANCELLED", paid: number[]) {
    const r = q.results.find((x) => x.providerId === providers[code]!.id)!;
    const p = await db.policy.create({
      data: {
        quoteId: q.id, resultId: r.id, customerId: q.customerId, brokerId: q.brokerId, providerId: r.providerId, requestedById: q.brokerId,
        idempotencyKey: crypto.randomUUID(), status, premiumCents: r.premiumCents!, installments: 10, startsAt: today,
        ...(status === "CANCELLED" ? { cancelledAt: new Date() } : {}),
      },
    });
    for (const [i, amount] of paid.entries()) {
      await db.payment.create({ data: { policyId: p.id, number: i + 1, amountCents: amount, dueDate: today, status: "PAID", paidAt: new Date() } });
    }
    return p;
  }

  // Ana: 3 cotações concluídas + 1 em andamento; converte 2 (uma depois cancelada).
  const a1 = await quote(ana, "100000001", [["atlas", "QUOTED", 200_000, 100], ["boreal", "QUOTED", 180_000, 500], ["cobalto", "FAILED", null, null]]);
  const a2 = await quote(ana, "100000002", [["atlas", "QUOTED", 150_000, 300], ["boreal", "DECLINED", null, 400], ["cobalto", "QUOTED", 160_000, 200]]);
  await quote(ana, "100000003", [["atlas", "QUOTED", 120_000, 200], ["boreal", "QUOTED", 130_000, 600], ["cobalto", "QUOTED", 140_000, 100]]);
  await quote(ana, "100000004", [["atlas", "QUOTED", 1, 1]], "PROCESSING");
  await policy(a1, "boreal", "ACTIVE", [18_000, 18_000]);
  await policy(a2, "atlas", "CANCELLED", [15_000]);
  // Bruno: 1 cotação convertida, que não pode aparecer para a Ana.
  const b1 = await quote(bruno, "200000001", [["atlas", "QUOTED", 999_900, 50]]);
  await policy(b1, "atlas", "ACTIVE", [99_990]);
}

beforeEach(resetDb);

describe("painel", () => {
  test("sem dados, taxas são null — não zero", async () => {
    const { summary } = (await (await req("GET", "/dashboard", { token: await token("ana@t.dev") })).json()) as { summary: { conversionRate: number | null } };
    expect(summary.conversionRate).toBeNull();
  });

  test("corretor vê só a própria carteira, com números conferidos à mão", async () => {
    await seedPortfolio();
    const body = (await (await req("GET", "/dashboard", { token: await token("ana@t.dev") })).json()) as {
      summary: Record<string, number>;
      providers: { code: string; quoted: number; contracted: number; failed: number; avgLatencyMs: number; conversionRate: number }[];
      series: { quotes: number; policies: number }[];
    };
    expect(body.summary).toMatchObject({
      totalQuotes: 4,
      pendingQuotes: 1,
      completedQuotes: 3,
      convertedQuotes: 2,
      activePolicies: 1,
      activePremiumCents: 180_000,
      revenueCents: 51_000,
    });
    expect(body.summary.conversionRate).toBeCloseTo(2 / 3);

    const atlas = body.providers.find((p) => p.code === "atlas")!;
    expect(atlas).toMatchObject({ quoted: 4, contracted: 1, failed: 0 });
    expect(atlas.avgLatencyMs).toBe(Math.round((100 + 300 + 200 + 1) / 4));
    const cobalto = body.providers.find((p) => p.code === "cobalto")!;
    expect(cobalto.failed).toBe(1);
    expect(body.series).toHaveLength(30);
    expect(body.series.at(-1)).toEqual(expect.objectContaining({ quotes: 4, policies: 2 }));
  });

  test("admin vê o consolidado", async () => {
    await seedPortfolio();
    const { summary } = (await (await req("GET", "/dashboard", { token: await token("admin@t.dev") })).json()) as { summary: Record<string, number> };
    expect(summary.totalQuotes).toBe(5);
    expect(summary.revenueCents).toBe(51_000 + 99_990);
  });

  test("segurado não acessa o painel", async () => {
    const passwordHash = await Bun.password.hash("senha123", "argon2id");
    await db.user.create({ data: { email: "c@t.dev", name: "C", role: "CUSTOMER", passwordHash } });
    expect((await req("GET", "/dashboard", { token: await token("c@t.dev") })).status).toBe(403);
  });
});

describe("relatório mensal", () => {
  test("JSON e CSV do mês corrente batem", async () => {
    await seedPortfolio();
    const t = await token("ana@t.dev");
    const month = new Date().toISOString().slice(0, 7);
    const rows = (await (await req("GET", `/reports/monthly?from=${month}&to=${month}`, { token: t })).json()) as Record<string, unknown>[];
    expect(rows).toEqual([{ month, quotes: 4, contracts: 2, conversionRate: 0.5, premiumCents: 330_000, revenueCents: 51_000, cancellations: 1 }]);

    const csv = await req("GET", `/reports/monthly?from=${month}&to=${month}&format=csv`, { token: t });
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(await csv.text()).toBe(`month,quotes,contracts,conversionRate,premiumCents,revenueCents,cancellations\n${month},4,2,0.5,330000,51000,1\n`);
  });

  test("período inválido ou longo demais → 422", async () => {
    const t = await token("ana@t.dev");
    expect((await req("GET", "/reports/monthly?from=2026-13", { token: t })).status).toBe(422);
    expect((await req("GET", "/reports/monthly?from=2026-05&to=2026-01", { token: t })).status).toBe(422);
    expect((await req("GET", "/reports/monthly?from=2020-01&to=2026-01", { token: t })).status).toBe(422);
  });

  test("CSV neutraliza fórmula e escapa aspas", () => {
    expect(toCsv([{ a: "=HYPERLINK(1)", b: 'diz "oi"', c: null }])).toBe(`a,b,c\n'=HYPERLINK(1),"diz ""oi""",\n`);
  });
});

describe("administração", () => {
  test("auditoria e saúde são só do admin", async () => {
    const ana = await token("ana@t.dev");
    expect((await req("GET", "/admin/audit", { token: ana })).status).toBe(403);
    expect((await req("GET", "/admin/health", { token: ana })).status).toBe(403);
    const admin = await token("admin@t.dev");
    const audit = (await (await req("GET", "/admin/audit?action=auth.", { token: admin })).json()) as { total: number };
    expect(audit.total).toBe(2); // os dois logins acima
  });

  test("saúde mostra backlog do outbox", async () => {
    await db.outboxEvent.create({ data: { topic: "email.job", payload: {}, createdAt: new Date(Date.now() - 90_000) } });
    const h = (await (await req("GET", "/admin/health", { token: await token("admin@t.dev") })).json()) as { outboxBacklog: number; outboxOldestAgeSec: number };
    expect(h.outboxBacklog).toBe(1);
    expect(h.outboxOldestAgeSec).toBeGreaterThanOrEqual(90);
  });

  test("cria corretor com convite; e-mail repetido → 409", async () => {
    const admin = await token("admin@t.dev");
    const res = await req("POST", "/admin/users", { token: admin, body: { name: "Carla Corretora", email: "Carla@T.dev", role: "BROKER" } });
    expect(res.status).toBe(201);
    expect(await db.email.count({ where: { to: "carla@t.dev" } })).toBe(1);
    expect((await req("POST", "/admin/users", { token: admin, body: { name: "Outra", email: "carla@t.dev", role: "BROKER" } })).status).toBe(409);
  });

  test("desativar corretor derruba as sessões; admin não altera a si mesmo", async () => {
    const admin = await login("admin@t.dev");
    const ana = await login("ana@t.dev");
    const anaId = (await db.user.findUniqueOrThrow({ where: { email: "ana@t.dev" } })).id;
    expect((await req("PATCH", `/admin/users/${anaId}`, { token: admin.token, body: { active: false } })).status).toBe(200);
    expect((await req("POST", "/auth/refresh", { cookie: ana.cookie })).status).toBe(401);
    const adminId = (await db.user.findUniqueOrThrow({ where: { email: "admin@t.dev" } })).id;
    expect((await req("PATCH", `/admin/users/${adminId}`, { token: admin.token, body: { active: false } })).status).toBe(409);
  });

  test("timeout da seguradora é editável e validado", async () => {
    const admin = await token("admin@t.dev");
    expect((await req("PATCH", "/admin/providers/atlas", { token: admin, body: { timeoutMs: 50 } })).status).toBe(422);
    expect((await req("PATCH", "/admin/providers/atlas", { token: admin, body: { timeoutMs: 2500 } })).status).toBe(200);
    expect((await db.insuranceProvider.findUniqueOrThrow({ where: { code: "atlas" } })).timeoutMs).toBe(2500);
  });
});
