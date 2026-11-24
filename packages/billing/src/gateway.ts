import { createHmac, timingSafeEqual } from "node:crypto";

export type ChargeStatus = "pending" | "paid" | "failed";
export interface Charge {
  id: string;
  reference: string;
  amountCents: number;
  status: ChargeStatus;
  failureReason?: string;
}

export class GatewayError extends Error {
  constructor(
    message: string,
    readonly transient: boolean,
  ) {
    super(message);
  }
}

/** Cliente do gateway de pagamento (sandbox). */
export class GatewayClient {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs = 5_000,
  ) {}

  private async call(path: string, init: RequestInit = {}) {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, { ...init, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (err) {
      throw new GatewayError(`gateway indisponível: ${(err as Error).name}`, true);
    }
    if (res.status >= 500 || res.status === 429) throw new GatewayError(`gateway HTTP ${res.status}`, true);
    if (!res.ok) throw new GatewayError(`gateway HTTP ${res.status}: ${await res.text()}`, false);
    return (await res.json()) as Charge;
  }

  /** `idempotencyKey` faz o gateway devolver a mesma cobrança se o pedido se repetir. */
  createCharge(input: { reference: string; amountCents: number; description: string; webhookUrl: string }, idempotencyKey: string) {
    return this.call("/gateway/charges", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
      body: JSON.stringify(input),
    });
  }

  getCharge(id: string) {
    return this.call(`/gateway/charges/${encodeURIComponent(id)}`);
  }
}

/** Assinatura no formato `t=<unix>,v1=<hex>` sobre `${t}.${corpo cru}`. */
export function signWebhook(secret: string, body: string, t = Math.floor(Date.now() / 1000)) {
  const v1 = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

/**
 * Verifica sobre o corpo CRU, antes de qualquer parse: reserializar JSON muda bytes e quebra
 * a assinatura. A tolerância de tempo barra replay de um webhook capturado.
 */
export function verifyWebhook(secret: string, body: string, header: string | null, toleranceSec = 300, now = Date.now()) {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((kv) => kv.split("=", 2) as [string, string]));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || !parts.v1 || Math.abs(now / 1000 - t) > toleranceSec) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(`${t}.${body}`).digest("hex"));
  const got = Buffer.from(parts.v1);
  return expected.length === got.length && timingSafeEqual(expected, got);
}
