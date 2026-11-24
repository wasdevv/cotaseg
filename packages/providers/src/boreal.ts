import { call, malformed } from "./http";
import type { InsuranceProvider, ProviderQuoteInput, ProviderQuoteOutcome } from "./types";

type BorealResponse =
  | { aceito: true; valor_premio_centavos: string; parcelas: number }
  | { aceito: false; motivo: string };

/** Boreal: JSON em português, centavos como string, pode recusar o risco. */
export class BorealProvider implements InsuranceProvider {
  readonly code = "boreal";
  constructor(private readonly baseUrl: string) {}

  async getQuote(input: ProviderQuoteInput, signal: AbortSignal): Promise<ProviderQuoteOutcome> {
    const res = await call(
      `${this.baseUrl}/boreal/cotacao`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          segurado: { documento: input.cpf, nascimento: input.birthDate, cep: input.cep },
          veiculo: { modelo: input.vehicle.model, ano: input.vehicle.year, uso: input.vehicle.usage },
          coberturas: input.coverages,
        }),
      },
      signal,
    );
    const body = (await res.json().catch(() => null)) as BorealResponse | null;
    if (!body || typeof body !== "object") malformed(this.code, "corpo vazio");
    if (body.aceito === false) return { kind: "declined", reason: body.motivo };
    const cents = Number(body.valor_premio_centavos);
    if (!Number.isInteger(cents) || cents <= 0) malformed(this.code, "valor_premio_centavos");
    return { kind: "quoted", premiumCents: cents, installments: body.parcelas };
  }
}
