import { describe, expect, test } from "bun:test";
import { cpf, db, quotePayload, waitFor } from "../helpers";
import { completedQuote, createQuote, useStack } from "../stack";

const { sim, api } = useStack();
const { req } = api;

async function quotedAndReady(body = quotePayload()) {
  const id = await createQuote(api, body);
  await completedQuote(id);
  return id;
}

const contract = async (quoteId: string, providerCode: string, key: string = crypto.randomUUID(), email = "ana@t.dev") =>
  req("POST", `/quotes/${quoteId}/contract`, { token: await api.token(email), key, body: { providerCode } });

const policyWhen = (id: string, pred: (p: NonNullable<Awaited<ReturnType<typeof db.policy.findUnique>>>) => boolean) =>
  waitFor(async () => {
    const p = await db.policy.findUnique({ where: { id } });
    return p && pred(p) ? p : null;
  });

const simState = async () =>
  (await (await fetch(`${sim.url}/__state`)).json()) as { issueCalls: Record<string, number>; issued: Record<string, Record<string, { number: string; cancelled: boolean }>> };

describe("contratação", () => {
  test("emite na seguradora, ativa com número, vigência de 1 ano e avisa por e-mail", async () => {
    const quoteId = await quotedAndReady();
    const res = await contract(quoteId, "atlas");
    expect(res.status).toBe(202);
    const { id, status } = (await res.json()) as { id: string; status: string };
    expect(status).toBe("PENDING");

    const p = await policyWhen(id, (p) => p.status === "ACTIVE");
    expect(p.policyNumber).toStartWith("ATL-");
    expect(p.protocol).toBeTruthy();
    expect(p.endsAt!.getUTCFullYear() - p.startsAt!.getUTCFullYear()).toBe(1);
    expect(await db.email.count({ where: { subject: { contains: p.policyNumber! } } })).toBe(1);
  });

  test("cada seguradora no seu formato: Boreal e Cobalto também emitem", async () => {
    for (const code of ["boreal", "cobalto"]) {
      const quoteId = await quotedAndReady(quotePayload({ customer: { ...quotePayload().customer, cpf: cpf(code === "boreal" ? "111444777" : "222555888") } }));
      const { id } = (await (await contract(quoteId, code)).json()) as { id: string };
      const p = await policyWhen(id, (p) => p.status === "ACTIVE");
      expect(p.policyNumber).toStartWith(code === "boreal" ? "BOR-" : "COB-");
    }
  });

  test("mesma Idempotency-Key devolve a mesma apólice", async () => {
    const quoteId = await quotedAndReady();
    const a = await contract(quoteId, "atlas", "same-key");
    const b = await contract(quoteId, "atlas", "same-key");
    expect(a.status).toBe(202);
    expect(b.status).toBe(200);
    expect(await db.policy.count()).toBe(1);
  });

  test("uma apólice viva por cotação; recusada libera outra seguradora", async () => {
    await sim.chaos({ provider: "boreal", rejectIssue: true });
    const quoteId = await quotedAndReady();
    const { id } = (await (await contract(quoteId, "boreal")).json()) as { id: string };
    expect((await contract(quoteId, "atlas")).status).toBe(409); // a da Boreal ainda está em andamento

    const rejected = await policyWhen(id, (p) => p.status === "REJECTED");
    expect(rejected.rejectionReason).toContain("risco");
    expect((await contract(quoteId, "atlas")).status).toBe(202);
  });

  test("cotação em processamento, vencida, ou seguradora que não cotou → recusado", async () => {
    const quoteId = await quotedAndReady(quotePayload({ vehicle: { model: "Onix", year: 2021, usage: "RIDESHARE" } }));
    expect((await contract(quoteId, "boreal")).status).toBe(422); // Boreal recusou cotar

    await db.quote.update({ where: { id: quoteId }, data: { status: "PROCESSING" } });
    expect((await contract(quoteId, "atlas")).status).toBe(409);

    await db.quote.update({ where: { id: quoteId }, data: { status: "COMPLETED", createdAt: new Date(Date.now() - 31 * 86_400_000) } });
    expect((await contract(quoteId, "atlas")).status).toBe(409);
  });

  test("corretor não contrata cotação de outro; segurado contrata a própria", async () => {
    const quoteId = await quotedAndReady();
    expect((await contract(quoteId, "atlas", undefined, "bruno@t.dev")).status).toBe(404);

    const passwordHash = await Bun.password.hash("senha123", "argon2id");
    const maria = await db.user.create({ data: { email: "maria@t.dev", name: "Maria", role: "CUSTOMER", passwordHash } });
    await db.customer.updateMany({ data: { userId: maria.id } });
    expect((await contract(quoteId, "atlas", undefined, "maria@t.dev")).status).toBe(202);
  });
});

describe("falhas na emissão", () => {
  test("seguradora emite mas a resposta estoura o timeout: o retry recebe a MESMA apólice", async () => {
    const quoteId = await quotedAndReady();
    await sim.chaos({ provider: "atlas", slowAfterIssueMs: 1_800 }); // timeout do worker é 1,5 s
    const { id } = (await (await contract(quoteId, "atlas")).json()) as { id: string };
    await waitFor(async () => (await simState()).issueCalls.atlas! >= 1 || null);
    await Bun.sleep(1_600);
    await sim.chaos({ provider: "atlas", slowAfterIssueMs: 0 });

    const p = await policyWhen(id, (p) => p.status === "ACTIVE");
    const state = await simState();
    expect(state.issueCalls.atlas).toBeGreaterThanOrEqual(2);
    expect(Object.keys(state.issued.atlas!)).toEqual([id]); // uma emissão só, apesar das duas chamadas
    expect(p.policyNumber).toBe(state.issued.atlas![id]!.number);
  }, 15_000);

  test("seguradora fora do ar: apólice fica PROCESSING com o erro; admin reprocessa depois", async () => {
    const quoteId = await quotedAndReady();
    await sim.chaos({ provider: "atlas", down: true });
    const { id } = (await (await contract(quoteId, "atlas")).json()) as { id: string };
    const stuck = await policyWhen(id, (p) => !!p.lastError?.startsWith("sem confirmação"));
    expect(stuck.status).toBe("PROCESSING");

    await sim.chaos({ provider: "atlas", down: false });
    const admin = await api.token("admin@t.dev");
    expect((await req("POST", `/policies/${id}/retry`, { token: admin })).status).toBe(202);
    const ok = await policyWhen(id, (p) => p.status === "ACTIVE");
    expect(ok.lastError).toBeNull();
  });
});

describe("cancelamento e renovação", () => {
  async function activePolicy() {
    const quoteId = await quotedAndReady();
    const { id } = (await (await contract(quoteId, "atlas")).json()) as { id: string };
    return policyWhen(id, (p) => p.status === "ACTIVE");
  }

  test("cancela na seguradora; pedido repetido não duplica; cancelada não cancela de novo", async () => {
    const p = await activePolicy();
    const t = await api.token("ana@t.dev");
    expect((await req("POST", `/policies/${p.id}/cancel`, { token: t, body: { reason: "venda do veículo" } })).status).toBe(202);
    expect((await req("POST", `/policies/${p.id}/cancel`, { token: t, body: { reason: "venda do veículo" } })).status).toBeOneOf([202, 409]);

    const done = await policyWhen(p.id, (x) => x.status === "CANCELLED");
    expect(done.cancelReason).toBe("venda do veículo");
    expect((await simState()).issued.atlas![p.id]!.cancelled).toBe(true);
    expect(await db.auditLog.count({ where: { resourceId: p.id, action: "policy.cancel_request" } })).toBe(1);
    expect((await req("POST", `/policies/${p.id}/cancel`, { token: t, body: { reason: "de novo" } })).status).toBe(409);
  });

  test("cancelar sem motivo → 422", async () => {
    const p = await activePolicy();
    expect((await req("POST", `/policies/${p.id}/cancel`, { token: await api.token("ana@t.dev"), body: {} })).status).toBe(422);
  });

  test("renovação só na janela de 60 dias e é idempotente", async () => {
    const p = await activePolicy();
    const t = await api.token("ana@t.dev");
    expect((await req("POST", `/policies/${p.id}/renew`, { token: t })).status).toBe(409);

    await db.policy.update({ where: { id: p.id }, data: { endsAt: new Date(Date.now() + 20 * 86_400_000) } });
    const a = await req("POST", `/policies/${p.id}/renew`, { token: t });
    const b = await req("POST", `/policies/${p.id}/renew`, { token: t });
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    const qa = (await a.json()) as { id: string };
    expect(((await b.json()) as { id: string }).id).toBe(qa.id);
    expect((await db.quote.findUniqueOrThrow({ where: { id: qa.id } })).renewalOfId).toBe(p.id);
  });

  test("apólice de outro corretor → 404; listagem filtra por status", async () => {
    const p = await activePolicy();
    const bruno = await api.token("bruno@t.dev");
    expect((await req("GET", `/policies/${p.id}`, { token: bruno })).status).toBe(404);
    const t = await api.token("ana@t.dev");
    const active = (await (await req("GET", "/policies?status=ACTIVE", { token: t })).json()) as { total: number };
    const cancelled = (await (await req("GET", "/policies?status=CANCELLED", { token: t })).json()) as { total: number };
    expect([active.total, cancelled.total]).toEqual([1, 0]);
  });
});
