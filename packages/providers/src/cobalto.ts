import { call, malformed } from "./http";
import type { InsuranceProvider, ProviderQuoteInput, ProviderQuoteOutcome } from "./types";

/** Cobalto: GET com query string e resposta em texto `status=OK;premium=1234.56;n=6`. */
export class CobaltoProvider implements InsuranceProvider {
  readonly code = "cobalto";
  constructor(private readonly baseUrl: string) {}

  async getQuote(input: ProviderQuoteInput, signal: AbortSignal): Promise<ProviderQuoteOutcome> {
    const qs = new URLSearchParams({
      doc: input.cpf,
      cep: input.cep,
      year: String(input.vehicle.year),
      cov: input.coverages.join(","),
    });
    const res = await call(`${this.baseUrl}/cobalto/quote?${qs}`, { method: "GET" }, signal);
    const fields = Object.fromEntries(
      (await res.text()).split(";").map((pair) => pair.split("=", 2) as [string, string]),
    );
    if (fields.status !== "OK") return { kind: "declined", reason: fields.reason ?? "recusado" };
    const premium = Number(fields.premium);
    const n = Number(fields.n);
    if (!Number.isFinite(premium) || !Number.isInteger(n)) malformed(this.code, "premium/n");
    return { kind: "quoted", premiumCents: Math.round(premium * 100), installments: n };
  }
}
