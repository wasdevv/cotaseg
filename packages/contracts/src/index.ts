import { z } from "zod";
import { isValidCpf } from "./cpf";

export { isValidCpf };

export const COVERAGES = ["COLLISION", "THEFT", "THIRD_PARTY", "GLASS", "ROADSIDE"] as const;
export type Coverage = (typeof COVERAGES)[number];

export const QuoteRequestSchema = z.object({
  customer: z.object({
    name: z.string().trim().min(3),
    cpf: z
      .string()
      .refine(isValidCpf, "CPF inválido")
      .transform((v) => v.replace(/\D/g, "")),
    birthDate: z.coerce.date().refine((d) => {
      const age = (Date.now() - d.getTime()) / (365.25 * 24 * 3600 * 1000);
      return age >= 18 && age <= 100;
    }, "Idade fora de 18–100 anos"),
    cep: z
      .string()
      .regex(/^\d{5}-?\d{3}$/, "CEP inválido")
      .transform((v) => v.replace("-", "")),
  }),
  vehicle: z.object({
    model: z.string().trim().min(2),
    year: z.number().int().min(1990).max(new Date().getFullYear() + 1),
    usage: z.enum(["PERSONAL", "WORK", "RIDESHARE"]),
  }),
  coverages: z.array(z.enum(COVERAGES)).min(1),
});
export type QuoteRequest = z.infer<typeof QuoteRequestSchema>;

export const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

/** Estados de uma resposta de seguradora. Terminais: QUOTED, DECLINED, FAILED, UNAVAILABLE. */
export const RESULT_STATUSES = ["PENDING", "RETRYING", "QUOTED", "DECLINED", "FAILED", "UNAVAILABLE"] as const;
export type ResultStatus = (typeof RESULT_STATUSES)[number];
export const TERMINAL_RESULT_STATUSES: readonly ResultStatus[] = ["QUOTED", "DECLINED", "FAILED", "UNAVAILABLE"];

export type QuoteStatus = "PROCESSING" | "COMPLETED";

export interface QuoteResultView {
  providerCode: string;
  providerName: string;
  status: ResultStatus;
  premiumCents: number | null;
  installments: number | null;
  attempts: number;
  latencyMs: number | null;
  error: string | null;
}

export interface QuoteView {
  id: string;
  status: QuoteStatus;
  createdAt: string;
  customerName: string;
  vehicle: QuoteRequest["vehicle"];
  coverages: Coverage[];
  results: QuoteResultView[];
}

/** Mensagem publicada na fila: uma por (cotação, seguradora). */
export interface ProviderJob {
  resultId: string;
  quoteId: string;
  providerCode: string;
  attempt: number;
}
