import { call, malformed } from "./http";
import type { InsuranceProvider, PolicyIssueInput, PolicyIssueOutcome, ProviderQuoteInput, ProviderQuoteOutcome } from "./types";

/** Atlas: JSON em inglês, prêmio em reais como número. */
export class AtlasProvider implements InsuranceProvider {
  readonly code = "atlas";
  constructor(private readonly baseUrl: string) {}

  async getQuote(input: ProviderQuoteInput, signal: AbortSignal): Promise<ProviderQuoteOutcome> {
    const res = await call(
      `${this.baseUrl}/atlas/v1/quotes`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          document: input.cpf,
          zipCode: input.cep,
          vehicleModel: input.vehicle.model,
          vehicleYear: input.vehicle.year,
          coverages: input.coverages,
        }),
      },
      signal,
    );
    const body = (await res.json().catch(() => null)) as { premium?: unknown; installments?: unknown } | null;
    if (!body || typeof body.premium !== "number" || typeof body.installments !== "number") {
      malformed(this.code, "premium/installments");
    }
    return { kind: "quoted", premiumCents: Math.round(body.premium * 100), installments: body.installments };
  }

  async issuePolicy(input: PolicyIssueInput, signal: AbortSignal): Promise<PolicyIssueOutcome> {
    const res = await call(
      `${this.baseUrl}/atlas/v1/policies`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": input.reference },
        body: JSON.stringify({
          document: input.cpf,
          vehicleModel: input.vehicle.model,
          vehicleYear: input.vehicle.year,
          coverages: input.coverages,
          premium: input.premiumCents / 100,
          installments: input.installments,
        }),
      },
      signal,
    );
    const body = (await res.json().catch(() => null)) as { policyNumber?: string; protocol?: string; rejected?: boolean; reason?: string } | null;
    if (body?.rejected) return { kind: "rejected", reason: body.reason ?? "recusada" };
    if (!body?.policyNumber || !body.protocol) malformed(this.code, "policyNumber/protocol");
    return { kind: "issued", policyNumber: body.policyNumber, protocol: body.protocol };
  }

  async cancelPolicy(policyNumber: string, reason: string, signal: AbortSignal) {
    await call(`${this.baseUrl}/atlas/v1/policies/${encodeURIComponent(policyNumber)}?reason=${encodeURIComponent(reason)}`, { method: "DELETE" }, signal);
  }
}
