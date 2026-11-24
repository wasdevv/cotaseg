import { cors } from "@elysiajs/cors";
import { swagger } from "@elysiajs/swagger";
import { LoginSchema, QuoteRequestSchema } from "@cotaseg/contracts";
import type { PrismaClient } from "@cotaseg/database";
import { Elysia } from "elysia";
import { LoginThrottle, tokens, type AuthUser } from "./auth";
import { json, problem } from "./http";
import { createQuote, quoteInclude, toView } from "./quotes";

export interface ApiOptions {
  db: PrismaClient;
  jwtSecret: string;
  corsOrigin?: string;
}

export function createApp({ db, jwtSecret, corsOrigin = "http://localhost:3100" }: ApiOptions) {
  const jwt = tokens(jwtSecret);
  const throttle = new LoginThrottle();
  const dummyHash = Bun.password.hash("timing-equalizer", "argon2id");

  const authed = async (request: Request, roles?: AuthUser["role"][]): Promise<AuthUser | Response> => {
    const user = await jwt.verify(request);
    if (user instanceof Response) return user;
    if (roles && !roles.includes(user.role)) return problem(403, "perfil sem permissão");
    return user;
  };

  return new Elysia()
    .use(cors({ origin: corsOrigin }))
    .use(swagger({ path: "/docs", documentation: { info: { title: "cotaseg API", version: "0.1.0" } } }))
    .get("/health", () => ({ ok: true }))

    .post("/auth/login", async ({ body }) => {
      const parsed = LoginSchema.safeParse(body);
      if (!parsed.success) return problem(422, "dados inválidos", parsed.error.flatten());
      const { email, password } = parsed.data;
      if (throttle.blocked(email)) return problem(429, "muitas tentativas, tente mais tarde");

      const user = await db.user.findUnique({ where: { email } });
      // Verifica um hash qualquer quando o e-mail não existe, para o tempo de resposta não revelar quem tem conta.
      const ok = await Bun.password.verify(password, user?.passwordHash ?? (await dummyHash));
      if (!user || !ok) {
        throttle.fail(email);
        return problem(401, "credenciais inválidas");
      }
      throttle.reset(email);
      await db.auditLog.create({ data: { userId: user.id, action: "auth.login", resource: "user", resourceId: user.id } });
      return { token: await jwt.sign({ id: user.id, role: user.role }), user: { id: user.id, name: user.name, role: user.role } };
    })

    .post("/quotes", async ({ request, body, set }) => {
      const user = await authed(request, ["BROKER"]);
      if (user instanceof Response) return user;
      const key = request.headers.get("idempotency-key");
      if (!key || key.length > 100) return problem(400, "cabeçalho Idempotency-Key obrigatório (até 100 caracteres)");

      const parsed = QuoteRequestSchema.safeParse(body);
      if (!parsed.success) return problem(422, "dados inválidos", parsed.error.flatten());

      const out = await createQuote(db, user.id, key, parsed.data);
      if (out.kind === "conflict") return problem(409, "Idempotency-Key já usada com outro corpo");
      set.status = out.kind === "created" ? 201 : 200;
      return toView(out.quote);
    })

    .get("/quotes", async ({ request, query }) => {
      const user = await authed(request);
      if (user instanceof Response) return user;
      const page = Math.max(1, Number(query.page) || 1);
      const take = 20;
      const where = user.role === "ADMIN" ? {} : { brokerId: user.id };
      const [items, total] = await Promise.all([
        db.quote.findMany({ where, include: quoteInclude, orderBy: { createdAt: "desc" }, take, skip: (page - 1) * take }),
        db.quote.count({ where }),
      ]);
      return { items: items.map(toView), page, total };
    })

    .get("/quotes/:id", async ({ request, params }) => {
      const user = await authed(request);
      if (user instanceof Response) return user;
      if (!/^[0-9a-f-]{36}$/i.test(params.id)) return problem(404, "cotação não encontrada");
      const q = await db.quote.findUnique({ where: { id: params.id }, include: quoteInclude });
      // 404 e não 403: não confirmar a outro corretor que a cotação existe.
      if (!q || (user.role !== "ADMIN" && q.brokerId !== user.id)) return problem(404, "cotação não encontrada");
      return toView(q);
    })

    .get("/admin/providers", async ({ request }) => {
      const user = await authed(request, ["ADMIN"]);
      if (user instanceof Response) return user;
      return db.insuranceProvider.findMany({ orderBy: { name: "asc" } });
    })

    .patch("/admin/providers/:code", async ({ request, params, body }) => {
      const user = await authed(request, ["ADMIN"]);
      if (user instanceof Response) return user;
      const active = (body as { active?: unknown } | null)?.active;
      if (typeof active !== "boolean") return problem(422, "campo active (boolean) obrigatório");
      const found = await db.insuranceProvider.findUnique({ where: { code: params.code } });
      if (!found) return problem(404, "seguradora não encontrada");
      const updated = await db.insuranceProvider.update({ where: { code: params.code }, data: { active } });
      await db.auditLog.create({
        data: { userId: user.id, action: active ? "provider.enable" : "provider.disable", resource: "provider", resourceId: found.id },
      });
      return json(200, updated);
    });
}
