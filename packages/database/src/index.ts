import { PrismaClient } from "@prisma/client";

export * from "@prisma/client";
export { enqueue, enqueueEmail } from "./outbox";

export function createDb(url = process.env.DATABASE_URL) {
  return new PrismaClient({ datasourceUrl: url });
}
