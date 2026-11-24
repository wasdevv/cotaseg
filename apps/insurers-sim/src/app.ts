import { Elysia } from "elysia";

/**
 * Três seguradoras fictícias, cada uma com contrato próprio — é isso que os adapters normalizam:
 *  - Atlas:   JSON em inglês, prêmio em reais (float), rápida.
 *  - Boreal:  JSON em português, prêmio em centavos como string, lenta, recusa carro de aplicativo.
 *  - Cobalto: GET com query string, resposta em texto `chave=valor;`, instável.
 * O comportamento de falha é controlado por POST /__chaos (usado nos testes e na demo).
 */

type Chaos = { failRate: number; extraLatencyMs: number; down: boolean };
const DEFAULT_LATENCY: Record<string, [number, number]> = {
  atlas: [40, 120],
  boreal: [300, 700],
  cobalto: [80, 250],
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rand = (min: number, max: number) => min + Math.random() * (max - min);

/** Prêmio base determinístico: mesma entrada, mesmo preço. */
function basePremium(year: number, coverages: string[], factor: number) {
  const age = Math.max(0, new Date().getFullYear() - year);
  const reais = (900 + coverages.length * 350 + age * 40) * factor;
  return Math.round(reais * 100) / 100;
}

export function createSim() {
  const chaos: Record<string, Chaos> = {};
  const get = (p: string): Chaos => chaos[p] ?? { failRate: 0, extraLatencyMs: 0, down: false };

  /** Aplica latência e falha configuradas; devolve Response se a chamada deve falhar. */
  async function disturb(provider: string): Promise<Response | null> {
    const c = get(provider);
    const [min, max] = DEFAULT_LATENCY[provider]!;
    await sleep(rand(min, max) + c.extraLatencyMs);
    if (c.down) return new Response("service unavailable", { status: 503 });
    if (Math.random() < c.failRate) return new Response("internal error", { status: 500 });
    return null;
  }

  return new Elysia()
    .post("/__chaos", ({ body }) => {
      const { provider, ...rest } = body as { provider: string } & Partial<Chaos>;
      chaos[provider] = { ...get(provider), ...rest };
      return chaos[provider];
    })
    .post("/__chaos/reset", () => {
      for (const k of Object.keys(chaos)) delete chaos[k];
      return { ok: true };
    })

    .post("/atlas/v1/quotes", async ({ body }) => {
      const fail = await disturb("atlas");
      if (fail) return fail;
      const b = body as { vehicleYear: number; coverages: string[] };
      return { premium: basePremium(b.vehicleYear, b.coverages, 1.0), installments: 10, currency: "BRL" };
    })

    .post("/boreal/cotacao", async ({ body }) => {
      const fail = await disturb("boreal");
      if (fail) return fail;
      const b = body as { veiculo: { ano: number; uso: string }; coberturas: string[] };
      if (b.veiculo.uso === "RIDESHARE") return { aceito: false, motivo: "Uso por aplicativo fora da política" };
      const reais = basePremium(b.veiculo.ano, b.coberturas, 0.92);
      return { aceito: true, valor_premio_centavos: String(Math.round(reais * 100)), parcelas: 12 };
    })

    .get("/cobalto/quote", async ({ query }) => {
      const fail = await disturb("cobalto");
      if (fail) return fail;
      const year = Number(query.year);
      const cov = String(query.cov ?? "").split(",").filter(Boolean);
      const reais = basePremium(year, cov, 1.07);
      return new Response(`status=OK;premium=${reais.toFixed(2)};n=6`, {
        headers: { "content-type": "text/plain" },
      });
    });
}
