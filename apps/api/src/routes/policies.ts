import { z } from "zod";
import { enqueue, Prisma } from "@cotaseg/database";
import type { QuoteRequest } from "@cotaseg/contracts";
import { Elysia } from "elysia";
import { guard, quoteScope, traceIdOf, type Deps } from "../context";
import { isUuid, json, pageParams, problem } from "../http";
import { QUOTE_VALIDITY_DAYS, RENEWAL_WINDOW_DAYS, policyInclude, policyScope } from "../policies";
import { createQuote, toView } from "../quotes";


export function policyRoutes(d: Deps) {
  const authed = guard(d);

  return new Elysia()
    /**
     * Contrata a cotação de uma seguradora. A cotação fica travada (FOR UPDATE) durante a
     * checagem, então dois cliques em seguradoras diferentes não geram duas apólices vivas.
     */
    .post("/quotes/:id/contract", async ({ request, params, body }) => {
      const user = await authed(request, ["BROKER", "CUSTOMER"]);
      if (user instanceof Response) return user;
      const key = request.headers.get("idempotency-key");
      if (!key || key.length > 100) return problem(400, "cabeçalho Idempotency-Key obrigatório");
      const parsed = z.object({ providerCode: z.string().min(1) }).safeParse(body);
      if (!parsed.success) return problem(422, "providerCode obrigatório");
      if (!isUuid(params.id)) return problem(404, "cotação não encontrada");

      const prior = await d.db.policy.findUnique({
        where: { requestedById_idempotencyKey: { requestedById: user.id, idempotencyKey: key } },
        include: policyInclude,
      });
      if (prior) return prior.quoteId === params.id ? json(200, prior) : problem(409, "Idempotency-Key já usada em outra contratação");

      try {
        const out = await d.db.$transaction(async (tx) => {
          const quote = await tx.quote.findFirst({ where: { id: params.id, ...quoteScope(user) } });
          if (!quote) return problem(404, "cotação não encontrada");
          await tx.$queryRaw`SELECT id FROM quotes WHERE id = ${quote.id}::uuid FOR UPDATE`;

          if (quote.status !== "COMPLETED") return problem(409, "cotação ainda em processamento");
          if (Date.now() - quote.createdAt.getTime() > QUOTE_VALIDITY_DAYS * 86_400_000) return problem(409, "cotação vencida, faça uma nova");
          const live = await tx.policy.findFirst({ where: { quoteId: quote.id, status: { in: ["PENDING", "PROCESSING", "ACTIVE"] } } });
          if (live) return problem(409, "esta cotação já tem uma apólice em andamento");

          const result = await tx.quoteResult.findFirst({ where: { quoteId: quote.id, provider: { code: parsed.data.providerCode } }, include: { provider: true } });
          if (!result || result.status !== "QUOTED") return problem(422, "essa seguradora não cotou");
          if (!result.provider.active) return problem(422, "seguradora desativada");

          const policy = await tx.policy.create({
            data: {
              quoteId: quote.id,
              resultId: result.id,
              customerId: quote.customerId,
              brokerId: quote.brokerId,
              providerId: result.providerId,
              requestedById: user.id,
              idempotencyKey: key,
              premiumCents: result.premiumCents!,
              installments: result.installments!,
            },
            include: policyInclude,
          });
          await enqueue(tx, "policy", { policyId: policy.id, action: "issue" }, traceIdOf(request));
          await tx.auditLog.create({ data: { userId: user.id, action: "policy.request", resource: "policy", resourceId: policy.id, metadata: { provider: parsed.data.providerCode } } });
          return json(202, policy);
        });
        return out;
      } catch (err) {
        // Mesma Idempotency-Key em paralelo: quem perdeu no índice único devolve a apólice de quem ganhou.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
          const won = await d.db.policy.findUnique({ where: { requestedById_idempotencyKey: { requestedById: user.id, idempotencyKey: key } }, include: policyInclude });
          if (won) return json(200, won);
        }
        throw err;
      }
    })

    .get("/policies", async ({ request, query }) => {
      const user = await authed(request);
      if (user instanceof Response) return user;
      const { page, take, skip } = pageParams(query);
      const statuses = ["PENDING", "PROCESSING", "ACTIVE", "REJECTED", "CANCELLED"] as const;
      const status = statuses.find((s) => s === query.status);
      const where: Prisma.PolicyWhereInput = { ...policyScope(user), ...(status ? { status } : {}) };
      const [items, total] = await Promise.all([
        d.db.policy.findMany({ where, include: policyInclude, orderBy: { createdAt: "desc" }, take, skip }),
        d.db.policy.count({ where }),
      ]);
      return { items, page, total, pageSize: take };
    })

    .get("/policies/:id", async ({ request, params }) => {
      const user = await authed(request);
      if (user instanceof Response) return user;
      if (!isUuid(params.id)) return problem(404, "apólice não encontrada");
      const p = await d.db.policy.findFirst({
        where: { id: params.id, ...policyScope(user) },
        include: {
          ...policyInclude,
          quote: { select: { request: true, createdAt: true } },
          renewals: { select: { id: true, status: true, createdAt: true } },
          payments: { orderBy: { number: "asc" } },
        },
      });
      if (!p) return problem(404, "apólice não encontrada");
      const history = await d.db.auditLog.findMany({ where: { resource: "policy", resourceId: p.id }, orderBy: { id: "asc" } });
      return { ...p, history: history.map((h) => ({ action: h.action, metadata: h.metadata, at: h.createdAt })) };
    })

    .post("/policies/:id/cancel", async ({ request, params, body }) => {
      const user = await authed(request);
      if (user instanceof Response) return user;
      if (!isUuid(params.id)) return problem(404, "apólice não encontrada");
      const reason = z.object({ reason: z.string().trim().min(3).max(500) }).safeParse(body);
      if (!reason.success) return problem(422, "informe o motivo (mín. 3 caracteres)");

      return d.db.$transaction(async (tx) => {
        const p = await tx.policy.findFirst({ where: { id: params.id, ...policyScope(user) } });
        if (!p) return problem(404, "apólice não encontrada");
        if (p.status !== "ACTIVE") return problem(409, `apólice ${p.status.toLowerCase()} não pode ser cancelada`);
        if (p.cancelRequestedAt) return json(202, p); // pedido repetido: já está a caminho
        const { count } = await tx.policy.updateMany({
          where: { id: p.id, cancelRequestedAt: null },
          data: { cancelRequestedAt: new Date(), cancelReason: reason.data.reason },
        });
        if (count) {
          await enqueue(tx, "policy", { policyId: p.id, action: "cancel" }, traceIdOf(request));
          await tx.auditLog.create({ data: { userId: user.id, action: "policy.cancel_request", resource: "policy", resourceId: p.id, metadata: { reason: reason.data.reason } } });
        }
        return json(202, await tx.policy.findUniqueOrThrow({ where: { id: p.id } }));
      });
    })

    .post("/policies/:id/renew", async ({ request, params }) => {
      const user = await authed(request, ["BROKER"]);
      if (user instanceof Response) return user;
      if (!isUuid(params.id)) return problem(404, "apólice não encontrada");
      const p = await d.db.policy.findFirst({ where: { id: params.id, brokerId: user.id }, include: { customer: true, quote: true } });
      if (!p) return problem(404, "apólice não encontrada");
      if (p.status !== "ACTIVE" || !p.endsAt) return problem(409, "só apólice ativa pode ser renovada");
      const daysLeft = (p.endsAt.getTime() - Date.now()) / 86_400_000;
      if (daysLeft > RENEWAL_WINDOW_DAYS) return problem(409, `renovação abre ${RENEWAL_WINDOW_DAYS} dias antes do fim da vigência`);

      const original = p.quote.request as Pick<QuoteRequest, "vehicle" | "coverages">;
      const data: QuoteRequest = {
        customer: { name: p.customer.name, cpf: p.customer.cpf, birthDate: p.customer.birthDate, cep: p.customer.cep },
        vehicle: original.vehicle,
        coverages: original.coverages,
      };
      // Chave derivada da apólice: renovar duas vezes devolve a mesma cotação de renovação.
      const out = await createQuote(d.db, user.id, `renewal:${p.id}`, data, { traceId: traceIdOf(request), renewalOfId: p.id });
      if (out.kind === "conflict") return problem(409, "renovação já aberta com outros dados");
      return json(out.kind === "created" ? 201 : 200, toView(out.quote));
    })

    .post("/policies/:id/retry", async ({ request, params }) => {
      const user = await authed(request, ["ADMIN"]);
      if (user instanceof Response) return user;
      if (!isUuid(params.id)) return problem(404, "apólice não encontrada");
      const p = await d.db.policy.findUnique({ where: { id: params.id } });
      if (!p) return problem(404, "apólice não encontrada");
      const action = p.status === "PROCESSING" || p.status === "PENDING" ? "issue" : p.status === "ACTIVE" && p.cancelRequestedAt ? "cancel" : null;
      if (!action) return problem(409, "nada a reprocessar");
      await d.db.$transaction(async (tx) => {
        await enqueue(tx, "policy", { policyId: p.id, action }, traceIdOf(request));
        await tx.auditLog.create({ data: { userId: user.id, action: "policy.retry", resource: "policy", resourceId: p.id, metadata: { action } } });
      });
      return json(202, { ok: true, action });
    });
}
