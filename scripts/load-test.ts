/**
 * Teste de carga do caminho de cotação: N clientes virtuais criam cotações em paralelo pela API
 * HTTP por um tempo fixo; depois mede quanto o pipeline (outbox → RabbitMQ → worker → seguradoras
 * simuladas) leva para concluir tudo.
 *
 *   bun scripts/load-test.ts --users 50 --seconds 30      # carga por tempo
 *   bun scripts/load-test.ts --users 50 --count 2000      # lote fixo, para medir a drenagem
 *
 * Mede: vazão e latência (p50/p95/p99) do POST /quotes, erros, e vazão/latência de conclusão
 * das cotações. Os números valem para a máquina e a configuração em que rodou — não são promessa.
 */
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    api: { type: "string", default: "http://localhost:4000" },
    users: { type: "string", default: "50" },
    seconds: { type: "string", default: "30" },
    count: { type: "string" },
    email: { type: "string", default: "ana@cotaseg.dev" },
    password: { type: "string", default: "senha123" },
    drainTimeout: { type: "string", default: "300" },
  },
});
const API = values.api!;
const USERS = Number(values.users);
const SECONDS = Number(values.seconds);

function cpf(n: number) {
  const d = String(100_000_000 + n).slice(-9).split("").map(Number);
  for (const len of [9, 10]) {
    const sum = d.slice(0, len).reduce((a, x, i) => a + x * (len + 1 - i), 0);
    const r = (sum * 10) % 11;
    d.push(r === 10 ? 0 : r);
  }
  return d.join("");
}

const pct = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]! : NaN);
const ms = (v: number) => `${v.toFixed(0)} ms`;

const login = await fetch(`${API}/auth/login`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: values.email, password: values.password }),
});
if (!login.ok) throw new Error(`login falhou: ${login.status}`);
const { token } = (await login.json()) as { token: string };

const latencies: number[] = [];
const errors = new Map<string, number>();
const created: { id: string; at: number }[] = [];
let seq = 0;
const COUNT = values.count ? Number(values.count) : Infinity;
const deadline = Date.now() + (Number.isFinite(COUNT) ? 3_600 : SECONDS) * 1000;

async function user(u: number) {
  while (Date.now() < deadline && seq < COUNT) {
    const n = seq++;
    const started = performance.now();
    try {
      const res = await fetch(`${API}/quotes`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "idempotency-key": `load-${Date.now()}-${u}-${n}` },
        body: JSON.stringify({
          customer: { name: `Carga ${n}`, cpf: cpf(n), birthDate: "1990-05-10", cep: "01310-100" },
          vehicle: { model: "Onix 1.0", year: 2021, usage: "PERSONAL" },
          coverages: ["COLLISION", "THEFT"],
        }),
      });
      const elapsed = performance.now() - started;
      if (res.status === 201) {
        latencies.push(elapsed);
        created.push({ id: ((await res.json()) as { id: string }).id, at: Date.now() });
      } else {
        errors.set(`HTTP ${res.status}`, (errors.get(`HTTP ${res.status}`) ?? 0) + 1);
        await res.body?.cancel();
      }
    } catch (err) {
      errors.set((err as Error).name, (errors.get((err as Error).name) ?? 0) + 1);
    }
  }
}

console.log(Number.isFinite(COUNT) ? `carga: ${COUNT} cotações com ${USERS} clientes virtuais contra ${API}` : `carga: ${USERS} clientes virtuais por ${SECONDS}s contra ${API}`);
const t0 = Date.now();
await Promise.all(Array.from({ length: USERS }, (_, i) => user(i)));
const httpSeconds = (Date.now() - t0) / 1000;
latencies.sort((a, b) => a - b);

console.log("\nPOST /quotes (resposta da API; o processamento continua em segundo plano)");
console.log(`  cotações criadas: ${created.length} em ${httpSeconds.toFixed(1)}s → ${(created.length / httpSeconds).toFixed(1)} req/s`);
console.log(`  latência p50 ${ms(pct(latencies, 50))} · p95 ${ms(pct(latencies, 95))} · p99 ${ms(pct(latencies, 99))} · máx ${ms(latencies.at(-1) ?? NaN)}`);
console.log(`  erros: ${errors.size ? [...errors].map(([k, v]) => `${k}×${v}`).join(", ") : "nenhum"}`);

// Espera o pipeline concluir: concluídas = criadas − ainda em processamento.
const processing = async () => {
  const res = await fetch(`${API}/quotes?status=PROCESSING&page=1`, { headers: { authorization: `Bearer ${token}` } });
  return ((await res.json()) as { total: number }).total;
};
const drainDeadline = Date.now() + Number(values.drainTimeout) * 1000;
let left = await processing();
while (left > 0 && Date.now() < drainDeadline) {
  await Bun.sleep(500);
  left = await processing();
}
const elapsed = (Date.now() - t0) / 1000;
const done = created.length - left;

console.log("\nPipeline (outbox → RabbitMQ → worker → 3 seguradoras → banco)");
console.log(`  concluídas: ${done} de ${created.length} em ${elapsed.toFixed(1)}s desde o início da carga → ${(done / elapsed).toFixed(1)} cotações/s`);
if (left > 0) console.log(`  NÃO DRENOU: ${left} ainda em processamento após ${values.drainTimeout}s de espera`);
else console.log(`  fila zerada ${(elapsed - httpSeconds).toFixed(1)}s depois do fim da carga`);
