import { QuoteRequestSchema } from "@cotaseg/contracts";
import type { Prisma } from "@cotaseg/database";
import { Elysia } from "elysia";
import { guard, quoteScope, traceIdOf, type Deps } from "../context";
import { isUuid, pageParams, problem } from "../http";
import { createQuote, quoteInclude, toView } from "../quotes";

export function quoteRoutes(d: Deps) {
  const authed = guard(d);

  return new Elysia({ prefix: "/quotes" })
    .post("/", async ({ request, body, set }) => {
      const user = await authed(request, ["BROKER"]);
      if (user instanceof Response) return user;
      const key = request.headers.get("idempotency-key");
      if (!key || key.length > 100) return problem(400, "cabeçalho Idempotency-Key obrigatório (até 100 caracteres)");

      const parsed = QuoteRequestSchema.safeParse(body);
      if (!parsed.success) return problem(422, "dados inválidos", parsed.error.flatten());

      const out = await createQuote(d.db, user.id, key, parsed.data, { traceId: traceIdOf(request) });
      if (out.kind === "conflict") return problem(409, "Idempotency-Key já usada com outro corpo");
      set.status = out.kind === "created" ? 201 : 200;
      return toView(out.quote);
    })

    .get("/", async ({ request, query }) => {
      const user = await authed(request);
      if (user instanceof Response) return user;
      const { page, take, skip } = pageParams(query);
      const where: Prisma.QuoteWhereInput = {
        ...quoteScope(user),
        ...(query.status === "PROCESSING" || query.status === "COMPLETED" ? { status: query.status as "PROCESSING" | "COMPLETED" } : {}),
        ...(query.customerId && isUuid(query.customerId) ? { customerId: query.customerId } : {}),
      };
      const [items, total] = await Promise.all([
        d.db.quote.findMany({ where, include: quoteInclude, orderBy: { createdAt: "desc" }, take, skip }),
        d.db.quote.count({ where }),
      ]);
      return { items: items.map(toView), page, total, pageSize: take };
    })

    .get("/:id", async ({ request, params }) => {
      const user = await authed(request);
      if (user instanceof Response) return user;
      if (!isUuid(params.id)) return problem(404, "cotação não encontrada");
      // findFirst com o recorte do perfil: a cotação de outro corretor responde 404, não 403,
      // para não confirmar que ela existe.
      const q = await d.db.quote.findFirst({ where: { id: params.id, ...quoteScope(user) }, include: quoteInclude });
      if (!q) return problem(404, "cotação não encontrada");
      return toView(q);
    })

    .get("/:id/events", async ({ request, params }) => {
      const user = await authed(request);
      if (user instanceof Response) return user;
      if (!isUuid(params.id)) return problem(404, "cotação não encontrada");
      const q = await d.db.quote.findFirst({ where: { id: params.id, ...quoteScope(user) }, select: { id: true } });
      if (!q) return problem(404, "cotação não encontrada");
      const events = await d.db.quoteEvent.findMany({ where: { quoteId: q.id }, orderBy: { id: "asc" } });
      return events.map((e) => ({ id: Number(e.id), type: e.type, payload: e.payload, createdAt: e.createdAt }));
    });
}
