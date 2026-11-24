import { call, malformed } from "./http";
import type { InsuranceProvider, ProviderQuoteInput, ProviderQuoteOutcome } from "./types";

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
}
