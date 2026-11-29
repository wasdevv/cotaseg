import { z } from "zod";
import { LoginSchema } from "@cotaseg/contracts";
import { enqueueEmail } from "@cotaseg/database";
import { Elysia } from "elysia";
import { LoginThrottle, REFRESH_COOKIE, randomToken, sessions, sha256 } from "../auth";
import { guard, traceIdOf, type Deps } from "../context";
import { clientIp, cookie, isUuid, json, problem, readCookie } from "../http";

const PasswordSchema = z.string().min(8, "mínimo 8 caracteres").max(128);

export function authRoutes(d: Deps) {
  const authed = guard(d);
  const throttle = d.throttle ?? new LoginThrottle();
  const sess = sessions(d.db, d.config);
  const dummyHash = Bun.password.hash("timing-equalizer", "argon2id");
  const meta = (r: Request) => ({ userAgent: r.headers.get("user-agent"), ip: clientIp(r) });
  const refreshCookie = (value: string, maxAge = d.config.refreshTtlDays * 86_400) =>
    cookie(REFRESH_COOKIE, value, { maxAge, path: "/auth", secure: d.config.cookieSecure });

  const issue = async (user: { id: string; name: string; email: string; role: "ADMIN" | "BROKER" | "CUSTOMER" }, sid: string, refresh: string) =>
    json(
      200,
      { token: await d.jwt.sign({ id: user.id, role: user.role, sid }), user: { id: user.id, name: user.name, email: user.email, role: user.role } },
      { "set-cookie": refreshCookie(refresh) },
    );

  return new Elysia({ prefix: "/auth" })
    .post("/login", async ({ body, request }) => {
      const parsed = LoginSchema.safeParse(body);
      if (!parsed.success) return problem(422, "dados inválidos", parsed.error.flatten());
      const email = parsed.data.email.toLowerCase();
      if (await throttle.blocked(email)) return problem(429, "muitas tentativas, tente mais tarde");

      const user = await d.db.user.findUnique({ where: { email } });
      // Verifica um hash qualquer quando o e-mail não existe: o tempo de resposta não revela quem tem conta.
      const ok = await Bun.password.verify(parsed.data.password, user?.passwordHash ?? (await dummyHash));
      if (!user || !ok || !user.active) {
        await throttle.fail(email);
        return problem(401, "credenciais inválidas");
      }
      await throttle.reset(email);
      const { session, refreshToken } = await sess.create(user.id, meta(request));
      await d.db.auditLog.create({ data: { userId: user.id, action: "auth.login", resource: "user", resourceId: user.id, metadata: { ip: clientIp(request) } } });
      return issue(user, session.id, refreshToken);
    })

    .post("/refresh", async ({ request }) => {
      const raw = readCookie(request, REFRESH_COOKIE);
      if (!raw) return problem(401, "sem sessão");
      const out = await sess.rotate(raw, meta(request));
      if ("error" in out) return json(401, { error: out.error }, { "set-cookie": refreshCookie("", 0) });
      return issue(out.user, out.session.id, out.refreshToken);
    })

    .post("/logout", async ({ request }) => {
      const raw = readCookie(request, REFRESH_COOKIE);
      if (raw) await sess.revokeByToken(raw);
      return json(200, { ok: true }, { "set-cookie": refreshCookie("", 0) });
    })

    .get("/me", async ({ request }) => {
      const u = await authed(request);
      if (u instanceof Response) return u;
      const user = await d.db.user.findUniqueOrThrow({ where: { id: u.id }, select: { id: true, name: true, email: true, role: true } });
      return user;
    })

    .get("/sessions", async ({ request }) => {
      const u = await authed(request);
      if (u instanceof Response) return u;
      const current = await d.db.session.findUnique({ where: { id: u.sid }, select: { familyId: true } });
      return (await sess.active(u.id)).map((s) => ({ ...s, current: s.familyId === current?.familyId }));
    })

    .delete("/sessions/:familyId", async ({ request, params }) => {
      const u = await authed(request);
      if (u instanceof Response) return u;
      if (!isUuid(params.familyId)) return problem(404, "sessão não encontrada");
      const { count } = await sess.revokeFamily(u.id, params.familyId);
      return count ? { ok: true } : problem(404, "sessão não encontrada");
    })

    .post("/password/forgot", async ({ body, request }) => {
      const parsed = z.object({ email: z.string().email() }).safeParse(body);
      if (!parsed.success) return problem(422, "e-mail inválido");
      const user = await d.db.user.findUnique({ where: { email: parsed.data.email.toLowerCase() } });
      if (user?.active) {
        const raw = randomToken();
        await d.db.$transaction(async (tx) => {
          await tx.passwordResetToken.create({
            data: { userId: user.id, tokenHash: sha256(raw), expiresAt: new Date(Date.now() + d.config.resetTtlMinutes * 60_000) },
          });
          await enqueueEmail(
            tx,
            {
              to: user.email,
              subject: "Redefinição de senha — cotaseg",
              text: `Olá, ${user.name}.\n\nPara definir uma nova senha, acesse:\n${d.config.webUrl}/reset?token=${raw}\n\nO link vale ${d.config.resetTtlMinutes} minutos. Se não foi você, ignore este e-mail.`,
            },
            traceIdOf(request),
          );
        });
      }
      // Mesma resposta exista ou não a conta.
      return json(202, { ok: true });
    })

    .post("/password/reset", async ({ body }) => {
      const parsed = z.object({ token: z.string().min(10), password: PasswordSchema }).safeParse(body);
      if (!parsed.success) return problem(422, "dados inválidos", parsed.error.flatten());
      const passwordHash = await Bun.password.hash(parsed.data.password, "argon2id");
      const userId = await d.db.$transaction(async (tx) => {
        // UPDATE condicional: dois resets com o mesmo token não passam os dois.
        const [row] = await tx.$queryRaw<{ user_id: string }[]>`
          UPDATE password_reset_tokens SET used_at = now()
          WHERE token_hash = ${sha256(parsed.data.token)} AND used_at IS NULL AND expires_at > now()
          RETURNING user_id`;
        if (!row) return null;
        await tx.user.update({ where: { id: row.user_id }, data: { passwordHash } });
        await tx.session.updateMany({ where: { userId: row.user_id, revokedAt: null }, data: { revokedAt: new Date() } });
        await tx.auditLog.create({ data: { userId: row.user_id, action: "auth.password_reset", resource: "user", resourceId: row.user_id } });
        return row.user_id;
      });
      return userId ? { ok: true } : problem(400, "link inválido ou expirado");
    });
}
