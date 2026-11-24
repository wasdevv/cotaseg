import type { ConfirmChannel } from "amqplib";
import { TERMINAL_RESULT_STATUSES, type ProviderJob, type QuoteRequest } from "@cotaseg/contracts";
import type { PrismaClient, ResultStatus } from "@cotaseg/database";
import { CircuitBreaker, ProviderError, type InsuranceProvider } from "@cotaseg/providers";
import type { Logger } from "pino";
import { DLQ, retryQueue } from "./topology";

export interface JobDeps {
  db: PrismaClient;
  ch: ConfirmChannel;
  providers: Map<string, InsuranceProvider>;
  breakers: Map<string, CircuitBreaker>;
  retryDelaysMs: number[];
  timeoutMs: number;
  log: Logger;
}

type Final = {
  status: Extract<ResultStatus, "QUOTED" | "DECLINED" | "FAILED" | "UNAVAILABLE">;
  premiumCents?: number;
  installments?: number;
  error?: string;
  latencyMs?: number;
};

/**
 * Processa uma mensagem (cotação × seguradora). O chamador dá ack quando isto resolve,
 * então todo efeito colateral (retry, DLQ, UPDATE) termina antes do ack.
 */
export async function processJob(job: ProviderJob, d: JobDeps): Promise<void> {
  const log = d.log.child({ quoteId: job.quoteId, provider: job.providerCode, attempt: job.attempt });
  const result = await d.db.quoteResult.findUnique({
    where: { id: job.resultId },
    include: { quote: { include: { customer: true } }, provider: true },
  });

  // Idempotência: resultado sumido, já terminal, ou mensagem de uma tentativa anterior
  // reentregue depois que a seguinte já começou — nada a fazer.
  if (!result || TERMINAL_RESULT_STATUSES.includes(result.status) || job.attempt < result.attempts) {
    log.info({ status: result?.status }, "mensagem obsoleta descartada");
    return;
  }

  const adapter = d.providers.get(job.providerCode);
  if (!adapter || !result.provider.active) {
    return finalize(d, job, { status: "UNAVAILABLE", error: "seguradora desativada" });
  }

  const breaker = d.breakers.get(job.providerCode) ?? new CircuitBreaker();
  d.breakers.set(job.providerCode, breaker);
  if (!breaker.tryAcquire()) {
    log.warn("circuito aberto, sem chamada");
    return finalize(d, job, { status: "UNAVAILABLE", error: "circuito aberto" });
  }

  await d.db.quoteResult.update({ where: { id: result.id }, data: { attempts: job.attempt } });

  const req = result.quote.request as Omit<QuoteRequest, "customer">;
  const c = result.quote.customer;
  const started = performance.now();
  try {
    const outcome = await adapter.getQuote(
      {
        cpf: c.cpf,
        birthDate: c.birthDate.toISOString().slice(0, 10),
        cep: c.cep,
        vehicle: req.vehicle,
        coverages: req.coverages,
      },
      AbortSignal.timeout(d.timeoutMs),
    );
    breaker.onSuccess();
    const latencyMs = Math.round(performance.now() - started);
    log.info({ latencyMs, outcome: outcome.kind }, "seguradora respondeu");
    return outcome.kind === "quoted"
      ? finalize(d, job, { status: "QUOTED", premiumCents: outcome.premiumCents, installments: outcome.installments, latencyMs })
      : finalize(d, job, { status: "DECLINED", error: outcome.reason, latencyMs });
  } catch (err) {
    const latencyMs = Math.round(performance.now() - started);
    const perr = err instanceof ProviderError ? err : new ProviderError(`erro interno: ${(err as Error).message}`, false);
    if (perr.transient) breaker.onFailure();
    else breaker.onSuccess(); // a seguradora respondeu; o erro é de contrato, não de disponibilidade

    const delay = d.retryDelaysMs[job.attempt - 1];
    if (perr.transient && delay !== undefined) {
      log.warn({ err: perr.message, delay }, "falha transitória, reagendando");
      await d.db.quoteResult.update({ where: { id: result.id }, data: { status: "RETRYING", error: perr.message, latencyMs } });
      await d.db.quoteEvent.create({
        data: { quoteId: job.quoteId, type: "provider.retry", payload: { provider: job.providerCode, attempt: job.attempt, error: perr.message } },
      });
      d.ch.sendToQueue(retryQueue(delay), Buffer.from(JSON.stringify({ ...job, attempt: job.attempt + 1 })), { persistent: true });
      await d.ch.waitForConfirms();
      return;
    }

    log.error({ err: perr.message }, "falha definitiva, indo para DLQ");
    d.ch.sendToQueue(DLQ, Buffer.from(JSON.stringify({ ...job, error: perr.message })), { persistent: true });
    await d.ch.waitForConfirms();
    return finalize(d, job, { status: "FAILED", error: perr.message, latencyMs });
  }
}

/**
 * Grava o estado final e, se era o último pendente, fecha a cotação. O FOR UPDATE na
 * cotação serializa as seguradoras da mesma cotação: sem ele, duas transações em
 * READ COMMITTED podiam cada uma ver a outra pendente e ninguém fechava a cotação.
 */
async function finalize(d: JobDeps, job: ProviderJob, f: Final) {
  await d.db.$transaction(async (tx) => {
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
    const pending = await tx.quoteResult.count({
      where: { quoteId: job.quoteId, status: { in: ["PENDING", "RETRYING"] } },
    });
    if (pending === 0) {
      await tx.quote.update({ where: { id: job.quoteId }, data: { status: "COMPLETED" } });
      await tx.quoteEvent.create({ data: { quoteId: job.quoteId, type: "quote.completed", payload: {} } });
    }
  });
}
