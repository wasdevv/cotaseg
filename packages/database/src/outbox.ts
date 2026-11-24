import type { Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;

/**
 * Enfileira um job no outbox. Sempre dentro da transação que mudou o estado: ou os dois
 * existem, ou nenhum. O relay do worker publica no RabbitMQ.
 */
export function enqueue(tx: Tx, kind: "quote" | "policy" | "payment" | "email", payload: Record<string, unknown>, traceId?: string) {
  return tx.outboxEvent.create({ data: { topic: `${kind}.job`, payload: { ...payload, ...(traceId ? { traceId } : {}) } } });
}

export async function enqueueEmail(tx: Tx, mail: { to: string; subject: string; text: string }, traceId?: string) {
  const email = await tx.email.create({ data: mail });
  await enqueue(tx, "email", { emailId: email.id }, traceId);
  return email;
}
