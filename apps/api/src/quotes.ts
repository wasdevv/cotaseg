import type { QuoteRequest, QuoteView } from "@cotaseg/contracts";
import { Prisma, traceFields, type PrismaClient, type TraceMeta } from "@cotaseg/database";

const include = { customer: true, results: { include: { provider: true }, orderBy: { provider: { name: "asc" } } } } as const;
type QuoteWithResults = Prisma.QuoteGetPayload<{ include: typeof include }>;

export function toView(q: QuoteWithResults): QuoteView {
  const req = q.request as Pick<QuoteRequest, "vehicle" | "coverages">;
  return {
    id: q.id,
    status: q.status,
    createdAt: q.createdAt.toISOString(),
    customerName: q.customer.name,
    vehicle: req.vehicle,
    coverages: req.coverages,
    results: q.results.map((r) => ({
      providerCode: r.provider.code,
      providerName: r.provider.name,
      status: r.status,
      premiumCents: r.premiumCents,
      installments: r.installments,
      attempts: r.attempts,
      latencyMs: r.latencyMs,
      error: r.error,
    })),
  };
}

export async function requestHash(data: QuoteRequest) {
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  return Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");
}

export type CreateOutcome =
  | { kind: "created"; quote: QuoteWithResults }
  | { kind: "replayed"; quote: QuoteWithResults }
  | { kind: "conflict" };

/**
 * Cria cotação + um resultado PENDING por seguradora ativa + um evento de outbox por resultado,
 * tudo numa transação: ou a cotação existe e as mensagens vão sair, ou nada existe.
 * Idempotency-Key repetida com o mesmo corpo devolve a cotação original; com corpo diferente, conflito.
 */
export async function createQuote(
  db: PrismaClient,
  brokerId: string,
  key: string,
  data: QuoteRequest,
  opts: { trace?: TraceMeta; renewalOfId?: string } = {},
): Promise<CreateOutcome> {
  const { trace, renewalOfId } = opts;
  const hash = await requestHash(data);
  const existing = async (): Promise<CreateOutcome | null> => {
    const q = await db.quote.findUnique({ where: { brokerId_idempotencyKey: { brokerId, idempotencyKey: key } }, include });
    if (!q) return null;
    return q.requestHash === hash ? { kind: "replayed", quote: q } : { kind: "conflict" };
  };

  const prior = await existing();
  if (prior) return prior;

  try {
    const quote = await db.$transaction(async (tx) => {
      const { name, cpf, birthDate, cep } = data.customer;
      // Cotar de novo para um cliente removido o traz de volta à carteira.
      const customer = await tx.customer.upsert({
        where: { brokerId_cpf: { brokerId, cpf } },
        update: { name, birthDate, cep, deletedAt: null },
        create: { brokerId, name, cpf, birthDate, cep },
      });
      const providers = await tx.insuranceProvider.findMany({ where: { active: true } });
      const q = await tx.quote.create({
        data: {
          brokerId,
          customerId: customer.id,
          idempotencyKey: key,
          requestHash: hash,
          renewalOfId,
          request: { vehicle: data.vehicle, coverages: data.coverages },
          results: { create: providers.map((p) => ({ providerId: p.id })) },
          events: { create: { type: "quote.requested", payload: { providers: providers.map((p) => p.code) } } },
        },
        include,
      });
      await tx.outboxEvent.createMany({
        data: q.results.map((r) => ({
          topic: "quote.job",
          payload: { resultId: r.id, quoteId: q.id, providerCode: r.provider.code, attempt: 1, ...traceFields(trace) },
        })),
      });
      await tx.auditLog.create({ data: { userId: brokerId, action: "quote.create", resource: "quote", resourceId: q.id } });
      return q;
    });
    return { kind: "created", quote };
  } catch (err) {
    // Duas requisições simultâneas com a mesma chave: a segunda perde no índice único.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const raced = await existing();
      if (raced) return raced;
    }
    throw err;
  }
}

export { include as quoteInclude };
