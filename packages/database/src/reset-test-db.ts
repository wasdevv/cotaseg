import { createDb } from "./index";

/**
 * Limpa um banco de TESTE (dados, não schema). Recusa qualquer banco cujo nome não termine
 * em _test ou _e2e: é a trava que impede este script de apagar dev ou produção por engano.
 */
const url = new URL(process.env.DATABASE_URL ?? "");
const name = url.pathname.slice(1);
if (!/_(test|e2e)$/.test(name)) {
  console.error(`recusado: "${name}" não é um banco de teste (precisa terminar em _test ou _e2e)`);
  process.exit(1);
}
const db = createDb();
const tables = await db.$queryRaw<{ tablename: string }[]>`
  SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
await db.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`);
console.log(`${name}: ${tables.length} tabelas limpas`);
await db.$disconnect();
