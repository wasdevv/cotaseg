import { PrismaClient } from "@prisma/client";

export * from "@prisma/client";
export { enqueue, enqueueEmail, traceFields, type TraceMeta } from "./outbox";

/**
 * DATABASE_URL direto (dev, testes) ou montada a partir das partes (ECS: a senha vem do segredo
 * que o próprio RDS gerencia e rotaciona, injetada como DB_PASSWORD).
 */
export function databaseUrl(env = process.env): string | undefined {
  if (env.DATABASE_URL) return env.DATABASE_URL;
  if (!env.DB_HOST || !env.DB_PASSWORD) return undefined;
  const user = encodeURIComponent(env.DB_USER ?? "cotaseg");
  const pass = encodeURIComponent(env.DB_PASSWORD);
  return `postgresql://${user}:${pass}@${env.DB_HOST}:${env.DB_PORT ?? 5432}/${env.DB_NAME ?? "cotaseg"}?sslmode=require`;
}

export function createDb(url = databaseUrl()) {
  return new PrismaClient({ datasourceUrl: url });
}
