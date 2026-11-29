import { settleCharge, verifyWebhook, type ChargeStatus } from "@cotaseg/billing";
import { Prisma } from "@cotaseg/database";
import { Elysia } from "elysia";
import { guard, type Deps } from "../context";
import { isUuid, json, pageParams, problem } from "../http";
import { policyScope } from "../policies";

type GatewayEvent = { id: string; type: string; data: { chargeId: string; failureReason?: string } };

export function paymentRoutes(d: Deps) {
  const authed = guard(d);

  return new Elysia()
    /**
     * Webhook do gateway. Ordem importa: assinatura sobre o corpo cru → registro do evento pela
     * chave do gateway (duplicado para aqui) → aplica com UPDATE guardado. Tudo numa transação:
     * se aplicar falhar, o evento não fica marcado como recebido e o reenvio do gateway funciona.
     */
    .post(
      "/webhooks/gateway",
      async ({ body, request }) => {
        const raw = typeof body === "string" ? body : "";
        if (!verifyWebhook(d.config.gatewayWebhookSecret, raw, request.headers.get("x-gateway-signature"))) {
          return problem(401, "assinatura inválida");
        }
        let event: GatewayEvent;
        try {
          event = JSON.parse(raw);
        } catch {
          return problem(400, "JSON inválido");
        }
        if (!event || typeof event !== "object" || typeof event.id !== "string" || typeof event.data?.chargeId !== "string") {
          return problem(400, "evento fora do contrato");
        }
        const status: ChargeStatus | null = event.type === "charge.paid" ? "paid" : event.type === "charge.failed" ? "failed" : null;

        try {
          const outcome = await d.db.$transaction(async (tx) => {
            await tx.webhookEvent.create({ data: { id: event.id, type: event.type, payload: event as unknown as Prisma.InputJsonValue } });
            const out = status ? await settleCharge(tx, event.data.chargeId, status, event.data.failureReason) : "ignored";
            await tx.webhookEvent.update({ where: { id: event.id }, data: { processedAt: new Date(), outcome: out } });
            return out;
          });
          return { ok: true, outcome };
        } catch (err) {
          if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return { ok: true, duplicate: true };
          throw err;
        }
      },
      { parse: "text" },
    )

    .get("/payments", async ({ request, query }) => {
      const user = await authed(request);
      if (user instanceof Response) return user;
      const { page, take, skip } = pageParams(query);
      const statuses = ["PENDING", "PROCESSING", "PAID", "FAILED", "CANCELLED"] as const;
      const status = statuses.find((s) => s === query.status);
      const where: Prisma.PaymentWhereInput = {
        policy: policyScope(user),
        ...(status ? { status } : {}),
        ...(query.policyId && isUuid(query.policyId) ? { policyId: query.policyId } : {}),
      };
      const [items, total] = await Promise.all([
        d.db.payment.findMany({
          where,
          orderBy: [{ dueDate: "asc" }, { number: "asc" }],
          take,
          skip,
          include: { policy: { select: { policyNumber: true, customer: { select: { name: true } } } } },
        }),
        d.db.payment.count({ where }),
      ]);
      return { items, page, total, pageSize: take };
    })

    /** Nova tentativa depois de recusa: volta para PENDING e o agendador abre outra cobrança. */
    .post("/payments/:id/retry", async ({ request, params }) => {
      const user = await authed(request, ["ADMIN", "BROKER"]);
      if (user instanceof Response) return user;
      if (!isUuid(params.id)) return problem(404, "parcela não encontrada");
      const pay = await d.db.payment.findFirst({ where: { id: params.id, policy: policyScope(user) }, include: { policy: true } });
      if (!pay) return problem(404, "parcela não encontrada");
      if (pay.status !== "FAILED") return problem(409, "só parcela recusada pode ser cobrada de novo");
      if (pay.policy.status !== "ACTIVE") return problem(409, "apólice não está ativa");
      await d.db.$transaction([
        d.db.payment.update({ where: { id: pay.id }, data: { status: "PENDING", chargeRequestedAt: null, gatewayChargeId: null } }),
        d.db.auditLog.create({
          data: { userId: user.id, action: "payment.retry", resource: "payment", resourceId: pay.id, metadata: { previousChargeId: pay.gatewayChargeId, reason: pay.failureReason } },
        }),
      ]);
      return json(202, { ok: true });
    });
}
