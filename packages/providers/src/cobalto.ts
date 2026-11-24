import { call, malformed } from "./http";
import { ProviderError } from "./types";
import type { InsuranceProvider, PolicyIssueInput, PolicyIssueOutcome, ProviderQuoteInput, ProviderQuoteOutcome } from "./types";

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
    const fields = parseKv(await res.text());
    if (fields.status !== "OK") return { kind: "declined", reason: fields.reason ?? "recusado" };
    const premium = Number(fields.premium);
    const n = Number(fields.n);
    if (!Number.isFinite(premium) || !Number.isInteger(n)) malformed(this.code, "premium/n");
    return { kind: "quoted", premiumCents: Math.round(premium * 100), installments: n };
  }

  async issuePolicy(input: PolicyIssueInput, signal: AbortSignal): Promise<PolicyIssueOutcome> {
    const form = new URLSearchParams({
      ref: input.reference,
      doc: input.cpf,
      year: String(input.vehicle.year),
      cov: input.coverages.join(","),
      premium: (input.premiumCents / 100).toFixed(2),
      n: String(input.installments),
    });
    const res = await call(`${this.baseUrl}/cobalto/policy`, { method: "POST", body: form }, signal);
    const f = parseKv(await res.text());
    if (f.status === "REJECTED") return { kind: "rejected", reason: f.reason ?? "recusada" };
    if (f.status !== "OK" || !f.policy || !f.protocol) malformed(this.code, "policy/protocol");
    return { kind: "issued", policyNumber: f.policy, protocol: f.protocol };
  }

  async cancelPolicy(policyNumber: string, reason: string, signal: AbortSignal) {
    const res = await call(
      `${this.baseUrl}/cobalto/policy/${encodeURIComponent(policyNumber)}/cancel`,
      { method: "POST", body: new URLSearchParams({ reason }) },
      signal,
    );
    const f = parseKv(await res.text());
    if (f.status !== "OK") throw new ProviderError(`cobalto: cancelamento recusado (${f.reason ?? "sem motivo"})`, false);
  }
}

function parseKv(text: string): Record<string, string> {
  return Object.fromEntries(text.split(";").map((pair) => pair.split("=", 2) as [string, string]));
}
