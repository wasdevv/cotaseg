import { createDb } from "./index";

const db = createDb();

const providers = [
  { code: "atlas", name: "Atlas Seguros" },
  { code: "boreal", name: "Boreal Seguradora" },
  { code: "cobalto", name: "Cobalto Seguros" },
];

const users = [
  { email: "admin@cotaseg.dev", name: "Admin", role: "ADMIN" as const },
  { email: "ana@cotaseg.dev", name: "Ana Corretora", role: "BROKER" as const },
  { email: "bruno@cotaseg.dev", name: "Bruno Corretor", role: "BROKER" as const },
];

for (const p of providers) {
  await db.insuranceProvider.upsert({ where: { code: p.code }, update: {}, create: p });
}
const passwordHash = await Bun.password.hash("senha123", "argon2id");
for (const u of users) {
  await db.user.upsert({ where: { email: u.email }, update: {}, create: { ...u, passwordHash } });
}
console.log(`seed: ${providers.length} seguradoras, ${users.length} usuários (senha: senha123)`);
await db.$disconnect();
