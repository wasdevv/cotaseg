import { TERMINAL_RESULT_STATUSES, type ProviderJob, type QuoteRequest } from "@cotaseg/contracts";
import type { PrismaClient, ResultStatus } from "@cotaseg/database";
import { ProviderError, type Breaker, type InsuranceProvider } from "@cotaseg/providers";
import { inSpan, SpanKind } from "@cotaseg/observability";
import { Transient, type Job, type JobHandler } from "../runner";

type Final = {
  status: Extract<ResultStatus, "QUOTED" | "DECLINED" | "FAILED" | "UNAVAILABLE">;
  premiumCents?: number;
  installments?: number;
  error?: string;
  latencyMs?: number;
};

export interface QuoteDeps {
  db: PrismaClient;
  providers: Map<string, InsuranceProvider>;
  breakers: Map<string, Breaker>;
  defaultTimeoutMs: number;
  newBreaker: (provider: string) => Breaker;
  observe?: (provider: string, outcome: string, latencyMs: number) => void;
}

/** Uma mensagem = uma cotação numa seguradora. */
export function quoteHandler(d: QuoteDeps): JobHandler<ProviderJob> {
  const breakerFor = (code: string) => {
    let b = d.breakers.get(code);
    if (!b) d.breakers.set(code, (b = d.newBreaker(code)));
    return b;
  };

  return {
    kind: "quote",

    async handle(job, log, ctx) {
      const result = await d.db.quoteResult.findUnique({
        where: { id: job.resultId },
        include: { quote: { include: { customer: true } }, provider: true },
      });
      // Idempotência: resultado sumido, já terminal, ou reentrega de tentativa anterior.
      if (!result || TERMINAL_RESULT_STATUSES.includes(result.status) || job.attempt < result.attempts) {
        log.info({ status: result?.status }, "mensagem obsoleta descartada");
        return;
      }

      const adapter = d.providers.get(job.providerCode);
      if (!adapter || !result.provider.active) return finalize(d.db, job, { status: "UNAVAILABLE", error: "seguradora desativada" });

      const breaker = breakerFor(job.providerCode);
      if (!(await breaker.tryAcquire())) {
        d.observe?.(job.providerCode, "circuit_open", 0);
        return finalize(d.db, job, { status: "UNAVAILABLE", error: "circuito aberto" });
      }

      await d.db.quoteResult.update({ where: { id: result.id }, data: { attempts: job.attempt } });
      const req = result.quote.request as Omit<QuoteRequest, "customer">;
      const c = result.quote.customer;
      const started = performance.now();
      try {
        const outcome = await inSpan(
          `quote ${job.providerCode}`,
          ctx,
          { "cotaseg.provider": job.providerCode, "cotaseg.quote_id": job.quoteId, "cotaseg.attempt": job.attempt },
          async (span) => {
            const out = await adapter.getQuote(
              { cpf: c.cpf, birthDate: c.birthDate.toISOString().slice(0, 10), cep: c.cep, vehicle: req.vehicle, coverages: req.coverages },
              AbortSignal.timeout(result.provider.timeoutMs ?? d.defaultTimeoutMs),
            );
            span.setAttribute("cotaseg.outcome", out.kind);
            return out;
          },
          SpanKind.CLIENT,
        );
        await breaker.onSuccess();
        const latencyMs = Math.round(performance.now() - started);
        d.observe?.(job.providerCode, outcome.kind, latencyMs);
        log.info({ provider: job.providerCode, latencyMs, outcome: outcome.kind }, "seguradora respondeu");
        return outcome.kind === "quoted"
          ? finalize(d.db, job, { status: "QUOTED", premiumCents: outcome.premiumCents, installments: outcome.installments, latencyMs })
          : finalize(d.db, job, { status: "DECLINED", error: outcome.reason, latencyMs });
      } catch (err) {
        const latencyMs = Math.round(performance.now() - started);
        const perr = err instanceof ProviderError ? err : new ProviderError(`erro interno: ${(err as Error).message}`, false);
        d.observe?.(job.providerCode, perr.transient ? "transient_error" : "error", latencyMs);
        if (!perr.transient) {
          await breaker.onSuccess(); // a seguradora respondeu; o erro é de contrato, não de disponibilidade
          return finalize(d.db, job, { status: "FAILED", error: perr.message, latencyMs });
        }
        await breaker.onFailure();
        throw new Transient(perr.message, { latencyMs });
      }
    },

    async onRetry(job, err) {
      await d.db.quoteResult.updateMany({
        where: { id: job.resultId, status: { in: ["PENDING", "RETRYING"] } },
        data: { status: "RETRYING", error: err.message, latencyMs: (err.data.latencyMs as number) ?? null },
      });
      await d.db.quoteEvent.create({
        data: { quoteId: job.quoteId, type: "provider.retry", payload: { provider: job.providerCode, attempt: job.attempt, error: err.message } },
      });
    },

    async onDead(job, err) {
      await finalize(d.db, job, { status: "FAILED", error: err.message, latencyMs: err.data.latencyMs as number | undefined });
    },
  };
}

/**
 * Grava o estado final e, se era o último pendente, fecha a cotação. O FOR UPDATE na
 * cotação serializa as seguradoras da mesma cotação: sem ele, duas transações em
 * READ COMMITTED podiam cada uma ver a outra pendente e ninguém fechava a cotação.
 */
async function finalize(db: PrismaClient, job: Job<ProviderJob>, f: Final) {
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM quotes WHERE id = ${job.quoteId}::uuid FOR UPDATE`;
    const { count } = await tx.quoteResult.updateMany({
      where: { id: job.resultId, status: { in: ["PENDING", "RETRYING"] } },
      data: {
        status: f.status,
        premiumCents: f.premiumCents ?? null,
        installments: f.installments ?? null,
        error: f.error ?? null,
        latencyMs: f.latencyMs ?? null,
      },
    });
    if (count === 0) return; // outra entrega já finalizou

    await tx.quoteEvent.create({
      data: { quoteId: job.quoteId, type: `provider.${f.status.toLowerCase()}`, payload: { provider: job.providerCode, ...f } },
    });
    const pending = await tx.quoteResult.count({ where: { quoteId: job.quoteId, status: { in: ["PENDING", "RETRYING"] } } });
    if (pending === 0) {
      await tx.quote.update({ where: { id: job.quoteId }, data: { status: "COMPLETED" } });
      await tx.quoteEvent.create({ data: { quoteId: job.quoteId, type: "quote.completed", payload: {} } });
    }
  });
}
