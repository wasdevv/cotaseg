import amqp from "amqplib";
import type { Logger } from "pino";

/**
 * Conecta ao RabbitMQ tentando de novo com espera crescente. O broker costuma passar no
 * healthcheck um pouco antes de aceitar AMQP — sem isto o worker morria no boot e ficava morto.
 */
export async function connectWithRetry(url: string, log: Logger, attempts = 20, baseDelayMs = 250) {
  for (let i = 1; ; i++) {
    try {
      return await amqp.connect(url);
    } catch (err) {
      if (i >= attempts) throw err;
      const delay = Math.min(baseDelayMs * 2 ** (i - 1), 5_000);
      log.warn({ attempt: i, delay, err: (err as Error).message }, "RabbitMQ indisponível, tentando de novo");
      await Bun.sleep(delay);
    }
  }
}
