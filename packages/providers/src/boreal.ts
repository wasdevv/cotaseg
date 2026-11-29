import { call, malformed } from "./http";
import type { InsuranceProvider, PolicyIssueInput, PolicyIssueOutcome, ProviderQuoteInput, ProviderQuoteOutcome } from "./types";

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

  async issuePolicy(input: PolicyIssueInput, signal: AbortSignal): Promise<PolicyIssueOutcome> {
    const res = await call(
      `${this.baseUrl}/boreal/apolices`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          referencia_externa: input.reference,
          segurado: { documento: input.cpf, nascimento: input.birthDate, cep: input.cep },
          veiculo: { modelo: input.vehicle.model, ano: input.vehicle.year, uso: input.vehicle.usage },
          coberturas: input.coverages,
          premio_centavos: String(input.premiumCents),
          parcelas: input.installments,
        }),
      },
      signal,
    );
    const body = (await res.json().catch(() => null)) as
      | { emitida: true; numero_apolice: string; protocolo: string }
      | { emitida: false; motivo: string }
      | null;
    if (!body || typeof body !== "object") malformed(this.code, "corpo vazio");
    if (body.emitida === false) return { kind: "rejected", reason: body.motivo };
    if (!body.numero_apolice) malformed(this.code, "numero_apolice");
    return { kind: "issued", policyNumber: body.numero_apolice, protocol: body.protocolo };
  }

  async cancelPolicy(policyNumber: string, reason: string, signal: AbortSignal) {
    await call(
      `${this.baseUrl}/boreal/apolices/${encodeURIComponent(policyNumber)}/cancelamento`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ motivo: reason }) },
      signal,
    );
  }
}
