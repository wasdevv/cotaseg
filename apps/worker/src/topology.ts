import type { Channel } from "amqplib";

export const EXCHANGE = "cotaseg";
export const KINDS = ["quote", "policy", "payment", "email"] as const;
export type JobKind = (typeof KINDS)[number];

/** Tópico do outbox e routing key do exchange são o mesmo nome. */
export const routingKey = (kind: JobKind) => `${kind}.job`;

export const queues = (kind: JobKind) => ({
  main: `${kind}.jobs`,
  dlq: `${kind}.dlq`,
  retry: (delayMs: number) => `${kind}.retry.${delayMs}ms`,
});

/**
 * Cada tipo de job tem fila principal, DLQ e uma fila de espera por degrau de backoff.
 * A mensagem espera o TTL da fila de espera e volta para a principal via dead-letter.
 * Uma fila por atraso evita o bloqueio de cabeça de fila que TTL por mensagem teria.
 */
export async function assertTopology(ch: Channel, retryDelaysMs: number[]) {
  await ch.assertExchange(EXCHANGE, "direct", { durable: true });
  for (const kind of KINDS) {
    const q = queues(kind);
    await ch.assertQueue(q.main, { durable: true });
    await ch.bindQueue(q.main, EXCHANGE, routingKey(kind));
    await ch.assertQueue(q.dlq, { durable: true });
    for (const delay of retryDelaysMs) {
      await ch.assertQueue(q.retry(delay), {
        durable: true,
        arguments: {
          "x-message-ttl": delay,
          "x-dead-letter-exchange": EXCHANGE,
          "x-dead-letter-routing-key": routingKey(kind),
        },
      });
    }
  }
}
