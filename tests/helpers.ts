import { createDb } from "@cotaseg/database";
import { createSim } from "../apps/insurers-sim/src/app";

export const db = createDb();
export const AMQP_URL = process.env.AMQP_URL ?? "amqp://guest:guest@localhost:5672";

/** Gera CPF válido a partir de 9 dígitos. */
export function cpf(base = "123456789"): string {
  const d = base.split("").map(Number);
  for (const len of [9, 10]) {
    const sum = d.slice(0, len).reduce((acc, n, i) => acc + n * (len + 1 - i), 0);
    const rest = (sum * 10) % 11;
    d.push(rest === 10 ? 0 : rest);
  }
  return d.join("");
}

export function quotePayload(overrides: Record<string, unknown> = {}) {
  return {
    customer: { name: "Maria Souza", cpf: cpf(), birthDate: "1990-05-10", cep: "01310-100" },
    vehicle: { model: "Onix 1.0", year: 2021, usage: "PERSONAL" },
    coverages: ["COLLISION", "THEFT"],
    ...overrides,
  };
}

/** Banco limpo + seed mínimo. TRUNCATE ... CASCADE é mais rápido que recriar o schema. */
export async function resetDb() {
  await db.$executeRawUnsafe(
    "TRUNCATE audit_logs, outbox_events, quote_events, quote_results, quotes, customers, users, insurance_providers RESTART IDENTITY CASCADE",
  );
  const passwordHash = await Bun.password.hash("senha123", "argon2id");
  await db.insuranceProvider.createMany({
    data: [
      { code: "atlas", name: "Atlas Seguros" },
      { code: "boreal", name: "Boreal Seguradora" },
      { code: "cobalto", name: "Cobalto Seguros" },
    ],
  });
  await db.user.createMany({
    data: [
      { email: "admin@t.dev", name: "Admin", role: "ADMIN", passwordHash },
      { email: "ana@t.dev", name: "Ana", role: "BROKER", passwordHash },
      { email: "bruno@t.dev", name: "Bruno", role: "BROKER", passwordHash },
    ],
  });
}

export function startSim() {
  const server = createSim().listen(0);
  const url = `http://localhost:${server.server!.port}`;
  const chaos = (body: Record<string, unknown>) =>
    fetch(`${url}/__chaos`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const reset = () => fetch(`${url}/__chaos/reset`, { method: "POST" });
  return { url, chaos, reset, stop: () => server.stop() };
}

export async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(50);
  }
  throw new Error(`waitFor: tempo esgotado (${timeoutMs} ms)`);
}
