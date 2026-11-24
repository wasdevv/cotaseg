import type { ConfirmChannel } from "amqplib";
import type { PrismaClient } from "@cotaseg/database";
import { EXCHANGE } from "./topology";

type Row = { id: bigint; topic: string; payload: unknown };

/**
 * Publica eventos do outbox no RabbitMQ. SKIP LOCKED deixa vários relays rodarem sem
 * publicar a mesma linha duas vezes; a linha só é marcada depois do confirm do broker.
 * Se o processo cair entre o confirm e o UPDATE, o evento sai de novo — o consumidor é
 * idempotente, então at-least-once aqui é seguro.
 */
export async function relayBatch(db: PrismaClient, ch: ConfirmChannel, limit = 100): Promise<number> {
  return db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Row[]>`
      SELECT id, topic, payload FROM outbox_events
      WHERE published_at IS NULL ORDER BY id LIMIT ${limit}
      FOR UPDATE SKIP LOCKED`;
    if (rows.length === 0) return 0;

    for (const row of rows) {
      ch.publish(EXCHANGE, row.topic, Buffer.from(JSON.stringify(row.payload)), {
        persistent: true,
        contentType: "application/json",
        messageId: `outbox-${row.id}`,
      });
    }
    await ch.waitForConfirms();
    await tx.$executeRaw`UPDATE outbox_events SET published_at = now() WHERE id = ANY(${rows.map((r) => r.id)})`;
    return rows.length;
  });
}
