import type { Channel } from "amqplib";

export const EXCHANGE = "cotaseg";
export const JOB_KEY = "provider.job";
export const JOB_QUEUE = "provider.jobs";
export const DLQ = "provider.dlq";
export const retryQueue = (delayMs: number) => `provider.retry.${delayMs}ms`;

/**
 * Backoff exponencial com uma fila por degrau: a mensagem espera o TTL da fila e volta
 * para `provider.jobs` via dead-letter. Uma fila por atraso evita o bloqueio de cabeça
 * de fila que TTL por mensagem teria numa fila única.
 */
export async function assertTopology(ch: Channel, retryDelaysMs: number[]) {
  await ch.assertExchange(EXCHANGE, "direct", { durable: true });
  await ch.assertQueue(JOB_QUEUE, { durable: true });
  await ch.bindQueue(JOB_QUEUE, EXCHANGE, JOB_KEY);
  await ch.assertQueue(DLQ, { durable: true });
  for (const delay of retryDelaysMs) {
    await ch.assertQueue(retryQueue(delay), {
      durable: true,
      arguments: {
        "x-message-ttl": delay,
        "x-dead-letter-exchange": EXCHANGE,
        "x-dead-letter-routing-key": JOB_KEY,
      },
    });
  }
}
