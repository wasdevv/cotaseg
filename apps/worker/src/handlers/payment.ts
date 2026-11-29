import { GatewayError, settleCharge, splitInstallments, type GatewayClient } from "@cotaseg/billing";
import { enqueue, type Prisma, type PrismaClient } from "@cotaseg/database";
import type { Logger } from "pino";
import { inSpan, SpanKind } from "@cotaseg/observability";
import { Transient, type JobHandler } from "../runner";

type Tx = Prisma.TransactionClient;
export type PaymentJob = { paymentId: string; action: "charge" };

/** Gancho de emissão: gera as parcelas na mesma transação que ativa a apólice. */
export async function createInstallments(tx: Tx, policyId: string) {
  const p = await tx.policy.findUniqueOrThrow({ where: { id: policyId } });
  const rows = splitInstallments(p.premiumCents, p.installments, p.startsAt!);
  await tx.payment.createMany({ data: rows.map((r) => ({ ...r, policyId })), skipDuplicates: true });
}

/** Gancho de cancelamento: parcela ainda não cobrada deixa de existir; a que está no gateway segue até o fim. */
export async function cancelOpenInstallments(tx: Tx, policyId: string) {
  await tx.payment.updateMany({ where: { policyId, status: "PENDING" }, data: { status: "CANCELLED" } });
}

/**
 * Abre a cobrança no gateway. Chave de idempotência = parcela + tentativa: o retry de um
 * timeout recebe a mesma cobrança; uma nova tentativa depois de recusa abre outra.
 */
export function paymentHandler(db: PrismaClient, gateway: GatewayClient, webhookUrl: string): JobHandler<PaymentJob> {
  return {
    kind: "payment",
    async handle(job, _log, ctx) {
      const pay = await db.payment.findUnique({ where: { id: job.paymentId }, include: { policy: true } });
      if (!pay || pay.status !== "PROCESSING" || pay.gatewayChargeId) return;
      try {
        const charge = await inSpan("gateway charge", ctx, { "cotaseg.payment_id": pay.id, "cotaseg.amount_cents": pay.amountCents }, () => gateway.createCharge(
          {
            reference: pay.id,
            amountCents: pay.amountCents,
            description: `Apólice ${pay.policy.policyNumber} — parcela ${pay.number}/${pay.policy.installments}`,
            webhookUrl,
          },
          `${pay.id}:${pay.chargeAttempts}`,
        ), SpanKind.CLIENT);
        await db.payment.update({ where: { id: pay.id }, data: { gatewayChargeId: charge.id } });
        // O gateway pode ter respondido já com o resultado final (cobrança repetida, por exemplo).
        if (charge.status !== "pending") await db.$transaction((tx) => settleCharge(tx, charge.id, charge.status, charge.failureReason, "create"));
      } catch (err) {
        if (err instanceof GatewayError && !err.transient) {
          await db.payment.updateMany({ where: { id: pay.id, status: "PROCESSING" }, data: { status: "FAILED", failureReason: err.message } });
          return;
        }
        throw new Transient((err as Error).message);
      }
    },
    async onDead(job, err) {
      // Sem cobrança aberta: volta para a fila do agendador na próxima rodada.
      await db.payment.updateMany({
        where: { id: job.paymentId, status: "PROCESSING", gatewayChargeId: null },
        data: { status: "PENDING", chargeRequestedAt: null, failureReason: `gateway: ${err.message}` },
      });
    },
  };
}

/** Parcelas vencidas e ainda não cobradas viram jobs. SKIP LOCKED deixa vários workers rodarem isto. */
export async function scheduleDueCharges(db: PrismaClient, today = new Date()) {
  return db.$transaction(async (tx) => {
    const due = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM payments
      WHERE status = 'PENDING' AND due_date <= ${today}::date AND charge_requested_at IS NULL
      ORDER BY due_date LIMIT 100
      FOR UPDATE SKIP LOCKED`;
    for (const { id } of due) {
      await tx.payment.update({ where: { id }, data: { status: "PROCESSING", chargeRequestedAt: new Date(), chargeAttempts: { increment: 1 } } });
      await enqueue(tx, "payment", { paymentId: id, action: "charge" });
    }
    return due.length;
  });
}

/**
 * Conciliação: cobrança em PROCESSING há mais que `olderThanMs` (webhook perdido ou atrasado)
 * é consultada direto no gateway. Usa o mesmo settleCharge do webhook, então chegar pelos dois
 * caminhos não duplica nada.
 */
export async function reconcile(db: PrismaClient, gateway: GatewayClient, olderThanMs: number, log: Logger) {
  const stale = await db.payment.findMany({
    where: { status: "PROCESSING", gatewayChargeId: { not: null }, updatedAt: { lt: new Date(Date.now() - olderThanMs) } },
    take: 100,
  });
  let settled = 0;
  for (const p of stale) {
    try {
      const charge = await gateway.getCharge(p.gatewayChargeId!);
      const out = await db.$transaction((tx) => settleCharge(tx, charge.id, charge.status, charge.failureReason, "reconciliation"));
      if (out === "paid" || out === "failed") settled++;
    } catch (err) {
      log.warn({ err: (err as Error).message, paymentId: p.id }, "conciliação falhou para a parcela");
    }
  }
  return settled;
}
