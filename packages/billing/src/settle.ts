import { enqueueEmail, type Prisma } from "@cotaseg/database";
import type { ChargeStatus } from "./gateway";

type Tx = Prisma.TransactionClient;

/**
 * Aplica o resultado de uma cobrança. Chamado pelo webhook E pela conciliação — o UPDATE só
 * pega parcela em PROCESSING, então quem chegar segundo não muda nada (e não manda e-mail de novo).
 */
export async function settleCharge(tx: Tx, chargeId: string, status: ChargeStatus, failureReason?: string, source = "webhook") {
  if (status === "pending") return "pending" as const;
  const payment = await tx.payment.findUnique({ where: { gatewayChargeId: chargeId }, include: { policy: { include: { broker: true, customer: true } } } });
  if (!payment) return "unknown_charge" as const;

  const { count } = await tx.payment.updateMany({
    where: { id: payment.id, status: "PROCESSING" },
    data: status === "paid" ? { status: "PAID", paidAt: new Date(), failureReason: null } : { status: "FAILED", failureReason: failureReason ?? "recusado" },
  });
  if (count === 0) return "already_settled" as const;

  await tx.auditLog.create({
    data: { action: `payment.${status}`, resource: "payment", resourceId: payment.id, metadata: { chargeId, source, policyId: payment.policyId, number: payment.number } },
  });
  if (status === "failed") {
    const to = [payment.policy.broker.email, ...(payment.policy.customer.email ? [payment.policy.customer.email] : [])];
    for (const addr of to) {
      await enqueueEmail(tx, {
        to: addr,
        subject: `Parcela ${payment.number} não foi paga`,
        text: `A cobrança da parcela ${payment.number} da apólice ${payment.policy.policyNumber} foi recusada: ${failureReason ?? "sem motivo"}.`,
      });
    }
  }
  return status;
}
