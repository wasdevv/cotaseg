import type { QuoteRequest } from "@cotaseg/contracts";
import { enqueueEmail, traceFields, type Prisma, type PrismaClient } from "@cotaseg/database";
import { ProviderError, type InsuranceProvider } from "@cotaseg/providers";
import { inSpan, SpanKind, type Context } from "@cotaseg/observability";
import { Transient, type JobHandler } from "../runner";

export type PolicyJob = { policyId: string; action: "issue" | "cancel" };
type Tx = Prisma.TransactionClient;

export interface PolicyDeps {
  db: PrismaClient;
  providers: Map<string, InsuranceProvider>;
  timeoutMs: number;
  /** Gancho chamado na mesma transação que ativa a apólice (o módulo de pagamentos gera as parcelas aqui). */
  onIssued?: (tx: Tx, policyId: string, traceId?: string) => Promise<void>;
  onCancelled?: (tx: Tx, policyId: string) => Promise<void>;
}

const brl = (cents: number) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const addYears = (d: Date, n: number) => new Date(Date.UTC(d.getUTCFullYear() + n, d.getUTCMonth(), d.getUTCDate()));

/**
 * Emissão e cancelamento na seguradora. A emissão vai com o id da apólice como chave de
 * idempotência: se a resposta se perder (timeout depois de a seguradora emitir), o retry
 * recebe a mesma apólice em vez de emitir outra.
 */
export function policyHandler(d: PolicyDeps): JobHandler<PolicyJob> {
  const load = (id: string) =>
    d.db.policy.findUnique({
      where: { id },
      include: { provider: true, customer: true, broker: true, quote: true },
    });

  const recipients = (p: NonNullable<Awaited<ReturnType<typeof load>>>) => [p.broker.email, ...(p.customer.email ? [p.customer.email] : [])];

  async function issue(job: { policyId: string; traceId?: string; traceparent?: string }, ctx: Context) {
    const trace = traceFields({ traceId: job.traceId, traceparent: job.traceparent });
    const p = await load(job.policyId);
    if (!p || (p.status !== "PENDING" && p.status !== "PROCESSING")) return;
    const adapter = d.providers.get(p.provider.code);
    if (!adapter) throw new ProviderError(`adapter ${p.provider.code} ausente`, false);

    await d.db.policy.update({ where: { id: p.id }, data: { status: "PROCESSING" } });
    const req = p.quote.request as Omit<QuoteRequest, "customer">;
    let outcome;
    try {
      outcome = await inSpan(`issue ${p.provider.code}`, ctx, { "cotaseg.provider": p.provider.code, "cotaseg.policy_id": p.id }, () => adapter.issuePolicy(
        {
          reference: p.id,
          cpf: p.customer.cpf,
          birthDate: p.customer.birthDate.toISOString().slice(0, 10),
          cep: p.customer.cep,
          vehicle: req.vehicle,
          coverages: req.coverages,
          premiumCents: p.premiumCents,
          installments: p.installments,
        },
        AbortSignal.timeout(p.provider.timeoutMs ?? d.timeoutMs),
      ), SpanKind.CLIENT);
    } catch (err) {
      const perr = err instanceof ProviderError ? err : new ProviderError((err as Error).message, false);
      await d.db.policy.update({ where: { id: p.id }, data: { lastError: perr.message } });
      if (perr.transient) throw new Transient(perr.message);
      return reject(p.id, `erro de integração: ${perr.message}`, trace);
    }

    if (outcome.kind === "rejected") return reject(p.id, outcome.reason, trace);

    await d.db.$transaction(async (tx) => {
      const today = new Date(new Date().toISOString().slice(0, 10));
      const { count } = await tx.policy.updateMany({
        where: { id: p.id, status: { in: ["PENDING", "PROCESSING"] } },
        data: {
          status: "ACTIVE",
          policyNumber: outcome.policyNumber,
          protocol: outcome.protocol,
          startsAt: today,
          endsAt: addYears(today, 1),
          lastError: null,
        },
      });
      if (count === 0) return;
      await d.onIssued?.(tx, p.id, job.traceId);
      await tx.auditLog.create({
        data: { action: "policy.issued", resource: "policy", resourceId: p.id, metadata: { policyNumber: outcome.policyNumber, protocol: outcome.protocol } },
      });
      for (const to of recipients(p)) {
        await enqueueEmail(
          tx,
          {
            to,
            subject: `Apólice ${outcome.policyNumber} emitida`,
            text: `A apólice ${outcome.policyNumber} (${p.provider.name}) foi emitida.\nProtocolo: ${outcome.protocol}\nPrêmio: ${brl(p.premiumCents)} em ${p.installments}x\nVigência: ${today.toISOString().slice(0, 10)} a ${addYears(today, 1).toISOString().slice(0, 10)}`,
          },
          trace,
        );
      }
    });
  }

  async function reject(policyId: string, reason: string, trace?: ReturnType<typeof traceFields>) {
    await d.db.$transaction(async (tx) => {
      const { count } = await tx.policy.updateMany({
        where: { id: policyId, status: { in: ["PENDING", "PROCESSING"] } },
        data: { status: "REJECTED", rejectionReason: reason },
      });
      if (count === 0) return;
      const p = await tx.policy.findUniqueOrThrow({ where: { id: policyId }, include: { broker: true, provider: true } });
      await tx.auditLog.create({ data: { action: "policy.rejected", resource: "policy", resourceId: policyId, metadata: { reason } } });
      await enqueueEmail(
        tx,
        { to: p.broker.email, subject: "Emissão recusada", text: `A ${p.provider.name} recusou a emissão: ${reason}.\nVocê pode contratar outra seguradora da mesma cotação.` },
        trace,
      );
    });
  }

  async function cancel(job: { policyId: string }, ctx: Context) {
    const p = await load(job.policyId);
    if (!p || p.status !== "ACTIVE" || !p.cancelRequestedAt || !p.policyNumber) return;
    const adapter = d.providers.get(p.provider.code)!;
    try {
      await inSpan(`cancel ${p.provider.code}`, ctx, { "cotaseg.provider": p.provider.code, "cotaseg.policy_id": p.id }, () =>
        adapter.cancelPolicy(p.policyNumber!, p.cancelReason ?? "a pedido do segurado", AbortSignal.timeout(p.provider.timeoutMs ?? d.timeoutMs)),
      SpanKind.CLIENT);
    } catch (err) {
      const perr = err instanceof ProviderError ? err : new ProviderError((err as Error).message, false);
      await d.db.policy.update({ where: { id: p.id }, data: { lastError: perr.message } });
      if (perr.transient) throw new Transient(perr.message);
      return; // fica ACTIVE com lastError: o admin vê e decide
    }
    await d.db.$transaction(async (tx) => {
      const { count } = await tx.policy.updateMany({
        where: { id: p.id, status: "ACTIVE" },
        data: { status: "CANCELLED", cancelledAt: new Date(), lastError: null },
      });
      if (count === 0) return;
      await d.onCancelled?.(tx, p.id);
      await tx.auditLog.create({ data: { action: "policy.cancelled", resource: "policy", resourceId: p.id, metadata: { reason: p.cancelReason } } });
      for (const to of recipients(p)) {
        await enqueueEmail(tx, { to, subject: `Apólice ${p.policyNumber} cancelada`, text: `A apólice ${p.policyNumber} foi cancelada. Motivo: ${p.cancelReason ?? "—"}.` });
      }
    });
  }

  return {
    kind: "policy",
    handle: (job, _log, ctx) => (job.action === "cancel" ? cancel(job, ctx) : issue(job, ctx)),
    async onDead(job, err) {
      // Sem resposta confirmada não dá para dizer que a seguradora não emitiu: a apólice fica
      // PROCESSING com o erro à vista, e o admin reprocessa (seguro, pela chave de idempotência).
      await d.db.policy.update({ where: { id: job.policyId }, data: { lastError: `sem confirmação após retries: ${err.message}` } });
      await d.db.auditLog.create({ data: { action: `policy.${job.action}_unconfirmed`, resource: "policy", resourceId: job.policyId, metadata: { error: err.message } } });
    },
  };
}
