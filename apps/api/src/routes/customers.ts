import { z } from "zod";
import { enqueueEmail, type Prisma } from "@cotaseg/database";
import { Elysia } from "elysia";
import { randomToken, sha256, type AuthUser } from "../auth";
import { customerScope, guard, traceIdOf, type Deps } from "../context";
import { isUuid, pageParams, problem } from "../http";
import { LocalStorage, sniff } from "../storage";

const MAX_UPLOAD = 10 * 1024 * 1024;
const KINDS = ["CNH", "CRLV", "PROOF_OF_ADDRESS", "OTHER"] as const;

const CustomerPatch = z
  .object({
    name: z.string().trim().min(3),
    email: z.string().email().toLowerCase().nullable(),
    phone: z.string().regex(/^\+?\d{10,13}$/, "telefone com DDD, só dígitos").nullable(),
    cep: z.string().regex(/^\d{5}-?\d{3}$/).transform((v) => v.replace("-", "")),
  })
  .partial();

export function customerRoutes(d: Deps) {
  const authed = guard(d);

  /** Busca o cliente dentro do recorte do perfil; fora dele, 404. */
  const load = (user: AuthUser, id: string) =>
    isUuid(id) ? d.db.customer.findFirst({ where: { id, deletedAt: null, ...customerScope(user) } }) : Promise.resolve(null);

  const audit = (user: AuthUser, action: string, id: string, metadata: Prisma.InputJsonValue = {}) =>
    d.db.auditLog.create({ data: { userId: user.id, action, resource: "customer", resourceId: id, metadata } });

  const routes = new Elysia({ prefix: "/customers" })
    .get("/", async ({ request, query }) => {
      const user = await authed(request, ["ADMIN", "BROKER"]);
      if (user instanceof Response) return user;
      const { page, take, skip } = pageParams(query);
      const q = query.q?.trim();
      const digits = q?.replace(/\D/g, "");
      const where: Prisma.CustomerWhereInput = {
        deletedAt: null,
        ...customerScope(user),
        ...(q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, ...(digits ? [{ cpf: { startsWith: digits } }] : [])] } : {}),
      };
      const [items, total] = await Promise.all([
        d.db.customer.findMany({
          where,
          orderBy: { name: "asc" },
          take,
          skip,
          include: { _count: { select: { quotes: true } } },
        }),
        d.db.customer.count({ where }),
      ]);
      return {
        items: items.map(({ _count, ...c }) => ({ ...c, quotes: _count.quotes, hasAccount: !!c.userId })),
        page,
        total,
        pageSize: take,
      };
    })

    .get("/:id", async ({ request, params }) => {
      const user = await authed(request);
      if (user instanceof Response) return user;
      const c = await load(user, params.id);
      if (!c) return problem(404, "cliente não encontrado");
      const [documents, history] = await Promise.all([
        d.db.customerDocument.findMany({ where: { customerId: c.id, deletedAt: null }, orderBy: { createdAt: "desc" } }),
        d.db.auditLog.findMany({
          where: { resource: "customer", resourceId: c.id },
          orderBy: { id: "desc" },
          take: 50,
          include: { user: { select: { name: true } } },
        }),
      ]);
      return {
        ...c,
        hasAccount: !!c.userId,
        documents: documents.map(({ storageKey: _k, ...doc }) => doc),
        history: history.map((h) => ({ id: Number(h.id), action: h.action, by: h.user?.name ?? null, metadata: h.metadata, at: h.createdAt })),
      };
    })

    .patch("/:id", async ({ request, params, body }) => {
      const user = await authed(request, ["ADMIN", "BROKER"]);
      if (user instanceof Response) return user;
      const c = await load(user, params.id);
      if (!c) return problem(404, "cliente não encontrado");
      const parsed = CustomerPatch.safeParse(body);
      if (!parsed.success) return problem(422, "dados inválidos", parsed.error.flatten());
      const changes = Object.fromEntries(
        Object.entries(parsed.data).filter(([k, v]) => (c as Record<string, unknown>)[k] !== v),
      );
      if (Object.keys(changes).length === 0) return c;
      const updated = await d.db.customer.update({ where: { id: c.id }, data: changes });
      const before = Object.fromEntries(Object.keys(changes).map((k) => [k, (c as Record<string, unknown>)[k] ?? null]));
      await audit(user, "customer.update", c.id, { before, after: changes } as Prisma.InputJsonValue);
      return updated;
    })

    .delete("/:id", async ({ request, params }) => {
      const user = await authed(request, ["ADMIN", "BROKER"]);
      if (user instanceof Response) return user;
      const c = await load(user, params.id);
      if (!c) return problem(404, "cliente não encontrado");
      // Soft delete: apólices e cotações continuam apontando para o cadastro, e a auditoria também.
      await d.db.customer.update({ where: { id: c.id }, data: { deletedAt: new Date() } });
      await audit(user, "customer.delete", c.id);
      return { ok: true };
    })

    .post("/:id/invite", async ({ request, params }) => {
      const user = await authed(request, ["ADMIN", "BROKER"]);
      if (user instanceof Response) return user;
      const c = await load(user, params.id);
      if (!c) return problem(404, "cliente não encontrado");
      if (c.userId) return problem(409, "cliente já tem acesso");
      if (!c.email) return problem(422, "cadastre o e-mail do cliente antes de convidar");

      const existing = await d.db.user.findUnique({ where: { email: c.email } });
      if (existing && existing.role !== "CUSTOMER") return problem(409, "e-mail já usado por um usuário interno");

      const raw = randomToken();
      await d.db.$transaction(async (tx) => {
        // A mesma pessoa pode ser cliente de dois corretores: a conta é uma só e passa a ver os dois cadastros.
        const account =
          existing ??
          (await tx.user.create({
            data: { email: c.email!, name: c.name, role: "CUSTOMER", passwordHash: await Bun.password.hash(randomToken(), "argon2id") },
          }));
        await tx.customer.update({ where: { id: c.id }, data: { userId: account.id } });
        if (!existing) {
          await tx.passwordResetToken.create({
            data: { userId: account.id, tokenHash: sha256(raw), expiresAt: new Date(Date.now() + 7 * 86_400_000) },
          });
        }
        await enqueueEmail(
          tx,
          {
            to: c.email!,
            subject: "Seu acesso ao cotaseg",
            text: existing
              ? `Olá, ${c.name}. Seu cadastro em mais uma corretora foi vinculado à sua conta. Entre em ${d.config.webUrl}/login.`
              : `Olá, ${c.name}.\n\nSeu corretor liberou seu acesso para acompanhar apólices e pagamentos.\nDefina sua senha em:\n${d.config.webUrl}/reset?token=${raw}\n\nO link vale 7 dias.`,
          },
          traceIdOf(request),
        );
        await tx.auditLog.create({ data: { userId: user.id, action: "customer.invite", resource: "customer", resourceId: c.id } });
      });
      return { ok: true };
    })

    .post("/:id/documents", async ({ request, params, body }) => {
      const user = await authed(request);
      if (user instanceof Response) return user;
      const c = await load(user, params.id);
      if (!c) return problem(404, "cliente não encontrado");
      const { file, kind } = (body ?? {}) as { file?: unknown; kind?: unknown };
      if (!(file instanceof Blob)) return problem(422, "envie o arquivo no campo file (multipart)");
      if (!KINDS.includes(kind as (typeof KINDS)[number])) return problem(422, `kind deve ser um de ${KINDS.join(", ")}`);
      if (file.size === 0 || file.size > MAX_UPLOAD) return problem(413, "arquivo vazio ou maior que 10 MB");

      const detected = sniff(new Uint8Array(await file.slice(0, 16).arrayBuffer()));
      if (!detected) return problem(415, "só PDF, JPEG ou PNG");

      const id = crypto.randomUUID();
      const storageKey = `customers/${c.id}/${id}.${detected.ext}`;
      await d.storage.put(storageKey, new Blob([await file.arrayBuffer()], { type: detected.type }));
      const fileName = (file instanceof File && file.name ? file.name : `documento.${detected.ext}`).slice(0, 200);
      const doc = await d.db.customerDocument.create({
        data: { id, customerId: c.id, kind: kind as (typeof KINDS)[number], fileName, contentType: detected.type, size: file.size, storageKey, uploadedById: user.id },
      });
      await audit(user, "customer.document_upload", c.id, { documentId: id, kind: doc.kind });
      const { storageKey: _k, ...out } = doc;
      return new Response(JSON.stringify(out), { status: 201, headers: { "content-type": "application/json" } });
    })

    .get("/:id/documents/:docId/url", async ({ request, params }) => {
      const user = await authed(request);
      if (user instanceof Response) return user;
      const c = await load(user, params.id);
      if (!c || !isUuid(params.docId)) return problem(404, "documento não encontrado");
      const doc = await d.db.customerDocument.findFirst({ where: { id: params.docId, customerId: c.id, deletedAt: null } });
      if (!doc) return problem(404, "documento não encontrado");
      return { url: d.storage.signedUrl(doc.storageKey, 300, doc.fileName), expiresIn: 300 };
    })

    .delete("/:id/documents/:docId", async ({ request, params }) => {
      const user = await authed(request, ["ADMIN", "BROKER"]);
      if (user instanceof Response) return user;
      const c = await load(user, params.id);
      if (!c || !isUuid(params.docId)) return problem(404, "documento não encontrado");
      const { count } = await d.db.customerDocument.updateMany({
        where: { id: params.docId, customerId: c.id, deletedAt: null },
        data: { deletedAt: new Date() },
      });
      if (!count) return problem(404, "documento não encontrado");
      await audit(user, "customer.document_delete", c.id, { documentId: params.docId });
      return { ok: true };
    });

  // Download do storage local (dev/testes). Em produção a URL é do próprio S3.
  if (d.storage instanceof LocalStorage) {
    const local = d.storage;
    return new Elysia().use(routes).get("/files/*", ({ params, query }) => {
      const key = params["*"];
      if (!local.verify(key, String(query.exp ?? ""), String(query.sig ?? ""))) return problem(403, "link inválido ou expirado");
      const file = Bun.file(local.path(key));
      const name = String(query.name ?? "documento").replace(/["\r\n]/g, "");
      return new Response(file, { headers: { "content-disposition": `attachment; filename="${name}"` } });
    });
  }
  return routes;
}
