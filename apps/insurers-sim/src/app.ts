import { signWebhook, type Charge } from "@cotaseg/billing";
import { Elysia } from "elysia";

/**
 * Três seguradoras fictícias, cada uma com contrato próprio — é isso que os adapters normalizam:
 *  - Atlas:   JSON em inglês, prêmio em reais (float), rápida.
 *  - Boreal:  JSON em português, prêmio em centavos como string, lenta, recusa carro de aplicativo.
 *  - Cobalto: GET com query string, resposta em texto `chave=valor;`, instável.
 * O comportamento de falha é controlado por POST /__chaos (usado nos testes e na demo).
 */

type Chaos = {
  failRate: number;
  extraLatencyMs: number;
  down: boolean;
  /** Recusa toda emissão de apólice. */
  rejectIssue: boolean;
  /** Emite a apólice, mas demora `slowAfterIssueMs` para responder — o caso "emitiu e o cliente estourou o timeout". */
  slowAfterIssueMs: number;
};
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

type GatewayChaos = {
  /** Toda cobrança é recusada. */
  decline: boolean;
  /** O gateway processa, mas o webhook se perde — só a conciliação descobre. */
  dropWebhooks: boolean;
  /** Cada webhook chega duas vezes. */
  duplicateWebhooks: boolean;
  processDelayMs: number;
};

export function createSim(opts: { webhookSecret?: string } = {}) {
  const webhookSecret = opts.webhookSecret ?? process.env.GATEWAY_WEBHOOK_SECRET ?? "dev-webhook-secret";
  const gwDefault: GatewayChaos = { decline: false, dropWebhooks: false, duplicateWebhooks: false, processDelayMs: 100 };
  let gw = { ...gwDefault };
  const charges = new Map<string, Charge & { webhookUrl: string }>();
  const chargeByKey = new Map<string, string>();
  const webhookLog: { eventId: string; status: number }[] = [];
  let chargeSeq = 0;

  async function deliver(c: Charge & { webhookUrl: string }) {
    const event = {
      id: `evt_${c.id}_${c.status}`,
      type: `charge.${c.status}`,
      data: { chargeId: c.id, reference: c.reference, failureReason: c.failureReason },
    };
    const body = JSON.stringify(event);
    const times = gw.duplicateWebhooks ? 2 : 1;
    for (let i = 0; i < times; i++) {
      try {
        const res = await fetch(c.webhookUrl, {
          method: "POST",
          headers: { "content-type": "application/json", "x-gateway-signature": signWebhook(webhookSecret, body) },
          body,
        });
        webhookLog.push({ eventId: event.id, status: res.status });
      } catch {
        webhookLog.push({ eventId: event.id, status: 0 });
      }
    }
  }

  const chaos: Record<string, Chaos> = {};
  const get = (p: string): Chaos => chaos[p] ?? { failRate: 0, extraLatencyMs: 0, down: false, rejectIssue: false, slowAfterIssueMs: 0 };

  // Apólices emitidas por seguradora: referência externa → número. É o que torna a emissão idempotente.
  const issued: Record<string, Map<string, { number: string; protocol: string; cancelled: boolean }>> = { atlas: new Map(), boreal: new Map(), cobalto: new Map() };
  const issueCalls: Record<string, number> = { atlas: 0, boreal: 0, cobalto: 0 };
  let seq = 1000;

  /** Emite (ou devolve a já emitida para a mesma referência). */
  async function issue(provider: string, prefix: string, ref: string) {
    issueCalls[provider]!++;
    const book = issued[provider]!;
    let p = book.get(ref);
    if (!p) {
      p = { number: `${prefix}-${++seq}`, protocol: `PRT-${provider.toUpperCase()}-${seq}`, cancelled: false };
      book.set(ref, p);
    }
    const slow = get(provider).slowAfterIssueMs;
    if (slow) await sleep(slow);
    return p;
  }
  const findByNumber = (provider: string, number: string) => [...issued[provider]!.values()].find((p) => p.number === number);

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
      for (const k of Object.keys(issued)) issued[k]!.clear();
      for (const k of Object.keys(issueCalls)) issueCalls[k] = 0;
      gw = { ...gwDefault };
      charges.clear();
      chargeByKey.clear();
      webhookLog.length = 0;
      return { ok: true };
    })
    .post("/__chaos/gateway", ({ body }) => {
      gw = { ...gw, ...(body as Partial<GatewayChaos>) };
      return gw;
    })
    .get("/__gateway", () => ({ charges: [...charges.values()], webhookLog }))

    // ---- Gateway de pagamento (sandbox) ----
    .post("/gateway/charges", ({ body, request }) => {
      const key = request.headers.get("idempotency-key");
      if (!key) return new Response(JSON.stringify({ error: "Idempotency-Key obrigatória" }), { status: 400 });
      const existing = chargeByKey.get(key);
      if (existing) {
        const { webhookUrl: _w, ...c } = charges.get(existing)!;
        return c;
      }
      const b = body as { reference: string; amountCents: number; webhookUrl: string };
      const charge = { id: `ch_${++chargeSeq}`, reference: b.reference, amountCents: b.amountCents, status: "pending" as const, webhookUrl: b.webhookUrl };
      charges.set(charge.id, charge);
      chargeByKey.set(key, charge.id);
      setTimeout(() => {
        const c = charges.get(charge.id)!;
        if (gw.decline) Object.assign(c, { status: "failed", failureReason: "cartão recusado" });
        else c.status = "paid";
        if (!gw.dropWebhooks) void deliver(c);
      }, gw.processDelayMs);
      const { webhookUrl: _w, ...out } = charge;
      return new Response(JSON.stringify(out), { status: 201, headers: { "content-type": "application/json" } });
    })
    .get("/gateway/charges/:id", ({ params }) => {
      const c = charges.get(params.id);
      if (!c) return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
      const { webhookUrl: _w, ...out } = c;
      return out;
    })
    .get("/__state", () => ({
      issueCalls,
      issued: Object.fromEntries(Object.entries(issued).map(([k, m]) => [k, Object.fromEntries(m)])),
    }))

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

    .post("/atlas/v1/policies", async ({ body, request }) => {
      const fail = await disturb("atlas");
      if (fail) return fail;
      const ref = request.headers.get("idempotency-key");
      if (!ref) return new Response("missing Idempotency-Key", { status: 400 });
      if (get("atlas").rejectIssue) return { rejected: true, reason: "Risk not accepted" };
      void body;
      const p = await issue("atlas", "ATL", ref);
      return new Response(JSON.stringify({ policyNumber: p.number, protocol: p.protocol }), { status: 201, headers: { "content-type": "application/json" } });
    })
    .delete("/atlas/v1/policies/:number", async ({ params }) => {
      const fail = await disturb("atlas");
      if (fail) return fail;
      const p = findByNumber("atlas", params.number);
      if (!p) return new Response("not found", { status: 404 });
      p.cancelled = true;
      return new Response(null, { status: 204 });
    })

    .post("/boreal/apolices", async ({ body }) => {
      const fail = await disturb("boreal");
      if (fail) return fail;
      const b = body as { referencia_externa: string };
      if (get("boreal").rejectIssue) return { emitida: false, motivo: "Análise de risco reprovada" };
      const p = await issue("boreal", "BOR", b.referencia_externa);
      return { emitida: true, numero_apolice: p.number, protocolo: p.protocol };
    })
    .post("/boreal/apolices/:numero/cancelamento", async ({ params }) => {
      const fail = await disturb("boreal");
      if (fail) return fail;
      const p = findByNumber("boreal", params.numero);
      if (!p) return new Response(JSON.stringify({ erro: "apólice inexistente" }), { status: 404 });
      p.cancelled = true;
      return { cancelada: true };
    })

    .post("/cobalto/policy", async ({ body }) => {
      const fail = await disturb("cobalto");
      if (fail) return fail;
      const b = body as Record<string, string>;
      const text = (t: string) => new Response(t, { headers: { "content-type": "text/plain" } });
      if (get("cobalto").rejectIssue) return text("status=REJECTED;reason=perfil fora da politica");
      const p = await issue("cobalto", "COB", b.ref!);
      return text(`status=OK;policy=${p.number};protocol=${p.protocol}`);
    })
    .post("/cobalto/policy/:number/cancel", async ({ params }) => {
      const fail = await disturb("cobalto");
      if (fail) return fail;
      const p = findByNumber("cobalto", params.number);
      const text = (t: string) => new Response(t, { headers: { "content-type": "text/plain" } });
      if (!p) return text("status=ERROR;reason=unknown policy");
      p.cancelled = true;
      return text("status=OK");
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
