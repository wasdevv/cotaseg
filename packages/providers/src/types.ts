import type { Coverage } from "@cotaseg/contracts";

/** Entrada já validada e normalizada que todo adapter recebe. */
export interface ProviderQuoteInput {
  cpf: string;
  birthDate: string; // YYYY-MM-DD
  cep: string;
  vehicle: { model: string; year: number; usage: "PERSONAL" | "WORK" | "RIDESHARE" };
  coverages: Coverage[];
}

export type ProviderQuoteOutcome =
  | { kind: "quoted"; premiumCents: number; installments: number }
  | { kind: "declined"; reason: string };

/**
 * `transient` decide o destino da mensagem: true volta para a fila com backoff,
 * false vai direto para FAILED (repetir não vai mudar a resposta).
 */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly transient: boolean,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export interface InsuranceProvider {
  readonly code: string;
  getQuote(input: ProviderQuoteInput, signal: AbortSignal): Promise<ProviderQuoteOutcome>;
}
