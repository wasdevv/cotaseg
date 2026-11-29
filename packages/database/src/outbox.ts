import type { Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;

/** Quem originou o job: request id (logs) e traceparent W3C (tracing). */
export type TraceMeta = { traceId?: string; traceparent?: string };
export const traceFields = (t?: string | TraceMeta): TraceMeta => {
  const m = typeof t === "string" ? { traceId: t } : (t ?? {});
  return Object.fromEntries(Object.entries(m).filter(([, v]) => v)) as TraceMeta;
};

/**
 * Enfileira um job no outbox. Sempre dentro da transação que mudou o estado: ou os dois
 * existem, ou nenhum. O relay do worker publica no RabbitMQ.
 */
export function enqueue(tx: Tx, kind: "quote" | "policy" | "payment" | "email", payload: Record<string, unknown>, trace?: string | TraceMeta) {
  return tx.outboxEvent.create({ data: { topic: `${kind}.job`, payload: { ...payload, ...traceFields(trace) } } });
}

export async function enqueueEmail(tx: Tx, mail: { to: string; subject: string; text: string }, trace?: string | TraceMeta) {
  const email = await tx.email.create({ data: mail });
  await enqueue(tx, "email", { emailId: email.id }, trace);
  return email;
}
