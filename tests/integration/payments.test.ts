import { describe, expect, test } from "bun:test";
import { signWebhook } from "@cotaseg/billing";
import { db, waitFor } from "../helpers";
import { completedQuote, createQuote, useStack } from "../stack";

const stack = useStack();
const { sim, api } = stack;

const gw = (body: Record<string, unknown>) =>
  fetch(`${sim.url}/__chaos/gateway`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function activePolicy() {
  const quoteId = await createQuote(api);
  await completedQuote(quoteId);
  const res = await api.req("POST", `/quotes/${quoteId}/contract`, { token: await api.token("ana@t.dev"), key: crypto.randomUUID(), body: { providerCode: "atlas" } });
  const { id } = (await res.json()) as { id: string };
  return waitFor(async () => {
    const p = await db.policy.findUnique({ where: { id }, include: { payments: { orderBy: { number: "asc" } } } });
    return p?.status === "ACTIVE" ? p : null;
  });
}

const paymentWhen = (policyId: string, number: number, status: string) =>
  waitFor(async () => {
    const p = await db.payment.findFirst({ where: { policyId, number } });
    return p?.status === status ? p : null;
  });

test("emissão gera as parcelas; a que vence hoje é cobrada e paga pelo webhook", async () => {
  const p = await activePolicy();
  expect(p.payments).toHaveLength(p.installments);
  expect(p.payments.reduce((a, x) => a + x.amountCents, 0)).toBe(p.premiumCents);

  const first = await paymentWhen(p.id, 1, "PAID");
  expect(first.gatewayChargeId).toStartWith("ch_");
  expect(await db.payment.count({ where: { policyId: p.id, status: "PENDING" } })).toBe(p.installments - 1);
  expect(await db.webhookEvent.count()).toBe(1);
});

test("cobrança recusada: FAILED com motivo e e-mail; nova tentativa abre outra cobrança e paga", async () => {
  await gw({ decline: true });
  const p = await activePolicy();
  const failed = await paymentWhen(p.id, 1, "FAILED");
  expect(failed.failureReason).toBe("cartão recusado");
  expect(await db.email.count({ where: { subject: "Parcela 1 não foi paga" } })).toBe(1);

  await gw({ decline: false });
  const t = await api.token("ana@t.dev");
  expect((await api.req("POST", `/payments/${failed.id}/retry`, { token: t })).status).toBe(202);
  const paid = await paymentWhen(p.id, 1, "PAID");
  expect(paid.chargeAttempts).toBe(2);
  expect(paid.gatewayChargeId).not.toBe(failed.gatewayChargeId);
});

test("webhook perdido: a conciliação consulta o gateway e liquida", async () => {
  await gw({ dropWebhooks: true });
  const p = await activePolicy();
  const paid = await paymentWhen(p.id, 1, "PAID");
  expect(await db.webhookEvent.count()).toBe(0);
  const audit = await db.auditLog.findFirstOrThrow({ where: { action: "payment.paid", resourceId: paid.id } });
  expect((audit.metadata as { source: string }).source).toBe("reconciliation");
});

test("webhook duplicado: um evento registrado, um pagamento, um registro de auditoria", async () => {
  await gw({ duplicateWebhooks: true });
  const p = await activePolicy();
  const paid = await paymentWhen(p.id, 1, "PAID");
  await waitFor(async () => {
    const log = ((await (await fetch(`${sim.url}/__gateway`)).json()) as { webhookLog: unknown[] }).webhookLog;
    return log.length >= 2 || null;
  });
  expect(await db.webhookEvent.count()).toBe(1);
  expect(await db.auditLog.count({ where: { action: "payment.paid", resourceId: paid.id } })).toBe(1);
});

describe("segurança do webhook", () => {
  const body = JSON.stringify({ id: "evt_x", type: "charge.paid", data: { chargeId: "ch_x" } });
  const post = (sig: string, b = body) =>
    fetch(`${stack.apiUrl}/webhooks/gateway`, { method: "POST", headers: { "content-type": "application/json", "x-gateway-signature": sig }, body: b });

  test("assinatura errada ou replay antigo → 401 e nada é gravado", async () => {
    expect((await post(signWebhook("segredo-errado", body))).status).toBe(401);
    expect((await post(signWebhook("test-webhook-secret", body, Math.floor(Date.now() / 1000) - 3600))).status).toBe(401);
    expect(await db.webhookEvent.count()).toBe(0);
  });

  test("assinatura válida para cobrança desconhecida: aceita e registra como unknown_charge", async () => {
    const res = await post(signWebhook("test-webhook-secret", body));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { outcome: string }).outcome).toBe("unknown_charge");
  });
});

test("cancelar a apólice cancela as parcelas futuras; a paga continua paga", async () => {
  const p = await activePolicy();
  await paymentWhen(p.id, 1, "PAID");
  await api.req("POST", `/policies/${p.id}/cancel`, { token: await api.token("ana@t.dev"), body: { reason: "desistência" } });
  await waitFor(async () => (await db.policy.findUnique({ where: { id: p.id } }))?.status === "CANCELLED" || null);
  const statuses = (await db.payment.findMany({ where: { policyId: p.id }, orderBy: { number: "asc" } })).map((x) => x.status);
  expect(statuses[0]).toBe("PAID");
  expect(new Set(statuses.slice(1))).toEqual(new Set(["CANCELLED"]));
});

test("parcelas de outro corretor não aparecem", async () => {
  await activePolicy();
  const bruno = await api.token("bruno@t.dev");
  expect(((await (await api.req("GET", "/payments", { token: bruno })).json()) as { total: number }).total).toBe(0);
});
