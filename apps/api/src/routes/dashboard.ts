import { z } from "zod";
import { enqueueEmail, Prisma, type PrismaClient } from "@cotaseg/database";
import { Elysia } from "elysia";
import { randomToken, sha256, type AuthUser } from "../auth";
import { guard, traceIdOf, type Deps } from "../context";
import { isUuid, json, pageParams, problem } from "../http";

/** Filtro de corretor para SQL cru: admin vê tudo, corretor só a própria carteira. */
const brokerFilter = (u: AuthUser, column: string) => (u.role === "ADMIN" ? Prisma.empty : Prisma.sql`AND ${Prisma.raw(column)} = ${u.id}::uuid`);
const n = (v: unknown) => Number(v ?? 0);

async function kpis(db: PrismaClient, u: AuthUser) {
  const [row] = await db.$queryRaw<Record<string, bigint | number | null>[]>`
    SELECT
      (SELECT count(*) FROM quotes q WHERE true ${brokerFilter(u, "q.broker_id")}) AS total_quotes,
      (SELECT count(*) FROM quotes q WHERE q.status = 'PROCESSING' ${brokerFilter(u, "q.broker_id")}) AS pending_quotes,
      (SELECT count(*) FROM quotes q WHERE q.status = 'COMPLETED' ${brokerFilter(u, "q.broker_id")}) AS completed_quotes,
      (SELECT count(DISTINCT p.quote_id) FROM policies p WHERE p.status IN ('ACTIVE','CANCELLED') ${brokerFilter(u, "p.broker_id")}) AS converted_quotes,
      (SELECT count(*) FROM policies p WHERE p.status = 'ACTIVE' ${brokerFilter(u, "p.broker_id")}) AS active_policies,
      (SELECT coalesce(sum(p.premium_cents), 0) FROM policies p WHERE p.status = 'ACTIVE' ${brokerFilter(u, "p.broker_id")}) AS active_premium_cents,
      (SELECT coalesce(sum(pay.amount_cents), 0) FROM payments pay JOIN policies p ON p.id = pay.policy_id
         WHERE pay.status = 'PAID' ${brokerFilter(u, "p.broker_id")}) AS revenue_cents,
      (SELECT count(*) FROM payments pay JOIN policies p ON p.id = pay.policy_id
         WHERE pay.status = 'FAILED' ${brokerFilter(u, "p.broker_id")}) AS failed_payments`;
  const completed = n(row!.completed_quotes);
  return {
    totalQuotes: n(row!.total_quotes),
    pendingQuotes: n(row!.pending_quotes),
    completedQuotes: completed,
    convertedQuotes: n(row!.converted_quotes),
    // null, não 0, quando não há base: "sem dados" e "ninguém converteu" são coisas diferentes.
    conversionRate: completed ? n(row!.converted_quotes) / completed : null,
    activePolicies: n(row!.active_policies),
    activePremiumCents: n(row!.active_premium_cents),
    revenueCents: n(row!.revenue_cents),
    failedPayments: n(row!.failed_payments),
  };
}

async function providerStats(db: PrismaClient, u: AuthUser) {
  const rows = await db.$queryRaw<Record<string, unknown>[]>`
    SELECT ip.code, ip.name, ip.active,
      count(r.id) AS total,
      count(*) FILTER (WHERE r.status = 'QUOTED') AS quoted,
      count(*) FILTER (WHERE r.status = 'DECLINED') AS declined,
      count(*) FILTER (WHERE r.status IN ('FAILED','UNAVAILABLE')) AS failed,
      (SELECT count(*) FROM policies p WHERE p.provider_id = ip.id AND p.status IN ('ACTIVE','CANCELLED') ${brokerFilter(u, "p.broker_id")}) AS contracted,
      avg(r.latency_ms) FILTER (WHERE r.status IN ('QUOTED','DECLINED')) AS avg_latency_ms,
      percentile_cont(0.95) WITHIN GROUP (ORDER BY r.latency_ms) FILTER (WHERE r.status IN ('QUOTED','DECLINED')) AS p95_latency_ms
    FROM insurance_providers ip
    LEFT JOIN quote_results r ON r.provider_id = ip.id
      AND r.quote_id IN (SELECT q.id FROM quotes q WHERE true ${brokerFilter(u, "q.broker_id")})
    GROUP BY ip.id ORDER BY ip.name`;
  return rows.map((r) => {
    const total = n(r.total);
    const quoted = n(r.quoted);
    return {
      code: r.code as string,
      name: r.name as string,
      active: r.active as boolean,
      total,
      quoted,
      declined: n(r.declined),
      failed: n(r.failed),
      contracted: n(r.contracted),
      conversionRate: quoted ? n(r.contracted) / quoted : null,
      failureRate: total ? n(r.failed) / total : null,
      avgLatencyMs: r.avg_latency_ms == null ? null : Math.round(n(r.avg_latency_ms)),
      p95LatencyMs: r.p95_latency_ms == null ? null : Math.round(n(r.p95_latency_ms)),
    };
  });
}

async function dailySeries(db: PrismaClient, u: AuthUser, days = 30) {
  const rows = await db.$queryRaw<{ day: Date; quotes: bigint; policies: bigint }[]>`
    SELECT d::date AS day,
      (SELECT count(*) FROM quotes q WHERE q.created_at::date = d::date ${brokerFilter(u, "q.broker_id")}) AS quotes,
      (SELECT count(*) FROM policies p WHERE p.starts_at = d::date AND p.status IN ('ACTIVE','CANCELLED') ${brokerFilter(u, "p.broker_id")}) AS policies
    FROM generate_series(current_date - ${days - 1}::int, current_date, interval '1 day') d
    ORDER BY d`;
  return rows.map((r) => ({ day: r.day.toISOString().slice(0, 10), quotes: n(r.quotes), policies: n(r.policies) }));
}

async function monthly(db: PrismaClient, u: AuthUser, from: string, to: string) {
  const rows = await db.$queryRaw<Record<string, unknown>[]>`
    SELECT to_char(m, 'YYYY-MM') AS month,
      (SELECT count(*) FROM quotes q WHERE date_trunc('month', q.created_at) = m ${brokerFilter(u, "q.broker_id")}) AS quotes,
      (SELECT count(*) FROM policies p WHERE date_trunc('month', p.starts_at) = m AND p.status IN ('ACTIVE','CANCELLED') ${brokerFilter(u, "p.broker_id")}) AS contracts,
      (SELECT coalesce(sum(p.premium_cents), 0) FROM policies p WHERE date_trunc('month', p.starts_at) = m AND p.status IN ('ACTIVE','CANCELLED') ${brokerFilter(u, "p.broker_id")}) AS premium_cents,
      (SELECT coalesce(sum(pay.amount_cents), 0) FROM payments pay JOIN policies p ON p.id = pay.policy_id
         WHERE pay.status = 'PAID' AND date_trunc('month', pay.paid_at) = m ${brokerFilter(u, "p.broker_id")}) AS revenue_cents,
      (SELECT count(*) FROM policies p WHERE date_trunc('month', p.cancelled_at) = m ${brokerFilter(u, "p.broker_id")}) AS cancellations
    FROM generate_series(to_date(${from}, 'YYYY-MM'), to_date(${to}, 'YYYY-MM'), interval '1 month') m
    ORDER BY m`;
  return rows.map((r) => {
    const quotes = n(r.quotes);
    return {
      month: r.month as string,
      quotes,
      contracts: n(r.contracts),
      conversionRate: quotes ? n(r.contracts) / quotes : null,
      premiumCents: n(r.premium_cents),
      revenueCents: n(r.revenue_cents),
      cancellations: n(r.cancellations),
    };
  });
}

const csvCell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  // Prefixo contra injeção de fórmula ao abrir no Excel/Sheets.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
export const toCsv = (rows: Record<string, unknown>[]) =>
  rows.length ? [Object.keys(rows[0]!).join(","), ...rows.map((r) => Object.values(r).map(csvCell).join(","))].join("\n") + "\n" : "";

const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const UserCreate = z.object({ name: z.string().trim().min(3), email: z.string().email().toLowerCase(), role: z.enum(["ADMIN", "BROKER"]) });
const UserPatch = z.object({ active: z.boolean(), role: z.enum(["ADMIN", "BROKER"]) }).partial();

export function dashboardRoutes(d: Deps) {
  const authed = guard(d);

  return new Elysia()
    .get("/dashboard", async ({ request }) => {
      const user = await authed(request, ["ADMIN", "BROKER"]);
      if (user instanceof Response) return user;
      const [summary, providers, series] = await Promise.all([kpis(d.db, user), providerStats(d.db, user), dailySeries(d.db, user)]);
      return { summary, providers, series };
    })

    .get("/reports/monthly", async ({ request, query }) => {
      const user = await authed(request, ["ADMIN", "BROKER"]);
      if (user instanceof Response) return user;
      const now = new Date().toISOString().slice(0, 7);
      const from = Month.safeParse(query.from ?? now);
      const to = Month.safeParse(query.to ?? now);
      if (!from.success || !to.success || from.data > to.data) return problem(422, "from/to no formato YYYY-MM, from ≤ to");
      const [fy, fm] = from.data.split("-").map(Number) as [number, number];
      const [ty, tm] = to.data.split("-").map(Number) as [number, number];
      if ((ty - fy) * 12 + (tm - fm) > 35) return problem(422, "no máximo 36 meses por relatório");
      const rows = await monthly(d.db, user, from.data, to.data);
      if (query.format === "csv") {
        return new Response(toCsv(rows), {
          headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="relatorio-${from.data}-${to.data}.csv"` },
        });
      }
      return rows;
    })

    .get("/admin/audit", async ({ request, query }) => {
      const user = await authed(request, ["ADMIN"]);
      if (user instanceof Response) return user;
      const { page, take, skip } = pageParams(query, 50);
      const where: Prisma.AuditLogWhereInput = {
        ...(query.resource ? { resource: query.resource } : {}),
        ...(query.action ? { action: { startsWith: query.action } } : {}),
        ...(query.resourceId ? { resourceId: query.resourceId } : {}),
        ...(query.userId && isUuid(query.userId) ? { userId: query.userId } : {}),
      };
      const [items, total] = await Promise.all([
        d.db.auditLog.findMany({ where, orderBy: { id: "desc" }, take, skip, include: { user: { select: { name: true, email: true } } } }),
        d.db.auditLog.count({ where }),
      ]);
      return { items: items.map((i) => ({ ...i, id: Number(i.id) })), page, total, pageSize: take };
    })

    /** Saúde do que roda em segundo plano: o que está parado e precisa de olho humano. */
    .get("/admin/health", async ({ request }) => {
      const user = await authed(request, ["ADMIN"]);
      if (user instanceof Response) return user;
      const hourAgo = new Date(Date.now() - 3_600_000);
      const [outbox, oldest, unconfirmed, stuckPayments, failedEmails] = await Promise.all([
        d.db.outboxEvent.count({ where: { publishedAt: null } }),
        d.db.outboxEvent.findFirst({ where: { publishedAt: null }, orderBy: { id: "asc" }, select: { createdAt: true } }),
        d.db.policy.findMany({ where: { status: { in: ["PENDING", "PROCESSING"] }, lastError: { not: null } }, select: { id: true, lastError: true, updatedAt: true } }),
        d.db.payment.count({ where: { status: "PROCESSING", updatedAt: { lt: hourAgo } } }),
        d.db.email.count({ where: { status: "FAILED" } }),
      ]);
      return {
        outboxBacklog: outbox,
        outboxOldestAgeSec: oldest ? Math.round((Date.now() - oldest.createdAt.getTime()) / 1000) : null,
        unconfirmedPolicies: unconfirmed,
        paymentsStuckOverOneHour: stuckPayments,
        failedEmails,
      };
    })

    .get("/admin/users", async ({ request, query }) => {
      const user = await authed(request, ["ADMIN"]);
      if (user instanceof Response) return user;
      const { page, take, skip } = pageParams(query, 50);
      const where: Prisma.UserWhereInput = query.role === "CUSTOMER" ? { role: "CUSTOMER" } : { role: { in: ["ADMIN", "BROKER"] } };
      const [items, total] = await Promise.all([
        d.db.user.findMany({ where, orderBy: { name: "asc" }, take, skip, select: { id: true, name: true, email: true, role: true, active: true, createdAt: true } }),
        d.db.user.count({ where }),
      ]);
      return { items, page, total, pageSize: take };
    })

    .post("/admin/users", async ({ request, body }) => {
      const admin = await authed(request, ["ADMIN"]);
      if (admin instanceof Response) return admin;
      const parsed = UserCreate.safeParse(body);
      if (!parsed.success) return problem(422, "dados inválidos", parsed.error.flatten());
      if (await d.db.user.findUnique({ where: { email: parsed.data.email } })) return problem(409, "e-mail já cadastrado");
      const raw = randomToken();
      const created = await d.db.$transaction(async (tx) => {
        const u = await tx.user.create({ data: { ...parsed.data, passwordHash: await Bun.password.hash(randomToken(), "argon2id") } });
        await tx.passwordResetToken.create({ data: { userId: u.id, tokenHash: sha256(raw), expiresAt: new Date(Date.now() + 7 * 86_400_000) } });
        await enqueueEmail(
          tx,
          { to: u.email, subject: "Seu acesso ao cotaseg", text: `Olá, ${u.name}. Defina sua senha em ${d.config.webUrl}/reset?token=${raw} (vale 7 dias).` },
          traceIdOf(request),
        );
        await tx.auditLog.create({ data: { userId: admin.id, action: "user.create", resource: "user", resourceId: u.id, metadata: { role: u.role } } });
        return u;
      });
      return json(201, { id: created.id, name: created.name, email: created.email, role: created.role, active: created.active });
    })

    .patch("/admin/users/:id", async ({ request, params, body }) => {
      const admin = await authed(request, ["ADMIN"]);
      if (admin instanceof Response) return admin;
      if (!isUuid(params.id)) return problem(404, "usuário não encontrado");
      const parsed = UserPatch.safeParse(body);
      if (!parsed.success || Object.keys(parsed.data).length === 0) return problem(422, "informe active e/ou role");
      if (params.id === admin.id) return problem(409, "não é possível alterar o próprio acesso");
      const target = await d.db.user.findUnique({ where: { id: params.id } });
      if (!target || target.role === "CUSTOMER") return problem(404, "usuário não encontrado");
      const updated = await d.db.$transaction(async (tx) => {
        const u = await tx.user.update({ where: { id: target.id }, data: parsed.data, select: { id: true, name: true, email: true, role: true, active: true } });
        // Desativar derruba as sessões: o próximo refresh falha e o acesso acaba em até 15 min.
        if (parsed.data.active === false) await tx.session.updateMany({ where: { userId: u.id, revokedAt: null }, data: { revokedAt: new Date() } });
        await tx.auditLog.create({
          data: { userId: admin.id, action: "user.update", resource: "user", resourceId: u.id, metadata: { before: { active: target.active, role: target.role }, after: parsed.data } },
        });
        return u;
      });
      return updated;
    });
}
