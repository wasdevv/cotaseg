import { beforeEach, describe, expect, test } from "bun:test";
import { sha256 } from "../../apps/api/src/auth";
import { client, cookieFrom, cpf, db, makeApp, quotePayload, resetDb } from "../helpers";

const app = makeApp();
const { req, login, token } = client(app);

beforeEach(resetDb);

describe("refresh token", () => {
  test("login entrega o refresh num cookie HttpOnly restrito a /auth", async () => {
    const res = await req("POST", "/auth/login", { body: { email: "ana@t.dev", password: "senha123" } });
    const setCookie = res.headers.get("set-cookie")!;
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Path=/auth");
    expect(setCookie).toContain("SameSite=Lax");
    expect(await res.text()).not.toContain(setCookie.split(";")[0]!.split("=")[1]!);
  });

  test("refresh rotaciona: novo access, novo cookie", async () => {
    const { cookie } = await login("ana@t.dev");
    const res = await req("POST", "/auth/refresh", { cookie });
    expect(res.status).toBe(200);
    const next = cookieFrom(res);
    expect(next).not.toBe(cookie);
    const { token: access } = (await res.json()) as { token: string };
    expect((await req("GET", "/auth/me", { token: access })).status).toBe(200);
  });

  test("reapresentar um refresh já usado revoga a família inteira", async () => {
    const { cookie: stolen } = await login("ana@t.dev");
    const legit = cookieFrom(await req("POST", "/auth/refresh", { cookie: stolen }));

    const replay = await req("POST", "/auth/refresh", { cookie: stolen });
    expect(replay.status).toBe(401);
    expect(((await replay.json()) as { error: string }).error).toContain("reuso");
    // O token legítimo da mesma família morreu junto.
    expect((await req("POST", "/auth/refresh", { cookie: legit })).status).toBe(401);
    expect(await db.auditLog.count({ where: { action: "auth.refresh_reuse" } })).toBe(1);
  });

  test("logout invalida o refresh", async () => {
    const { cookie } = await login("ana@t.dev");
    await req("POST", "/auth/logout", { cookie });
    expect((await req("POST", "/auth/refresh", { cookie })).status).toBe(401);
  });

  test("sessões: uma por dispositivo; encerrar uma derruba só aquela", async () => {
    const pc = await login("ana@t.dev");
    const phone = await login("ana@t.dev");
    await req("POST", "/auth/refresh", { cookie: phone.cookie }); // rotação não cria "dispositivo" novo

    const list = (await (await req("GET", "/auth/sessions", { token: pc.token })).json()) as { familyId: string; current: boolean }[];
    expect(list).toHaveLength(2);
    const other = list.find((s) => !s.current)!;
    expect((await req("DELETE", `/auth/sessions/${other.familyId}`, { token: pc.token })).status).toBe(200);
    expect((await req("POST", "/auth/refresh", { cookie: pc.cookie })).status).toBe(200);
  });

  test("usuário desativado não entra nem renova", async () => {
    const { cookie } = await login("ana@t.dev");
    await db.user.update({ where: { email: "ana@t.dev" }, data: { active: false } });
    expect((await req("POST", "/auth/login", { body: { email: "ana@t.dev", password: "senha123" } })).status).toBe(401);
    expect((await req("POST", "/auth/refresh", { cookie })).status).toBe(401);
  });
});

describe("recuperação de senha", () => {
  const forgot = (email: string) => req("POST", "/auth/password/forgot", { body: { email } });
  const tokenFromEmail = async () => {
    const email = await db.email.findFirstOrThrow({ orderBy: { createdAt: "desc" } });
    return /token=([\w-]+)/.exec(email.text)![1]!;
  };

  test("e-mail inexistente responde igual e não envia nada", async () => {
    expect((await forgot("ninguem@t.dev")).status).toBe(202);
    expect(await db.email.count()).toBe(0);
  });

  test("gera e-mail pelo outbox e guarda só o hash do token", async () => {
    expect((await forgot("ana@t.dev")).status).toBe(202);
    const raw = await tokenFromEmail();
    expect(await db.outboxEvent.count({ where: { topic: "email.job" } })).toBe(1);
    const stored = await db.passwordResetToken.findFirstOrThrow();
    expect(stored.tokenHash).toBe(sha256(raw));
    expect(stored.tokenHash).not.toContain(raw);
  });

  test("redefine a senha, derruba as sessões e o link não serve duas vezes", async () => {
    const { cookie } = await login("ana@t.dev");
    await forgot("ana@t.dev");
    const raw = await tokenFromEmail();

    expect((await req("POST", "/auth/password/reset", { body: { token: raw, password: "nova-senha-123" } })).status).toBe(200);
    expect((await req("POST", "/auth/refresh", { cookie })).status).toBe(401);
    expect((await req("POST", "/auth/login", { body: { email: "ana@t.dev", password: "senha123" } })).status).toBe(401);
    expect((await req("POST", "/auth/login", { body: { email: "ana@t.dev", password: "nova-senha-123" } })).status).toBe(200);
    expect((await req("POST", "/auth/password/reset", { body: { token: raw, password: "outra-senha-123" } })).status).toBe(400);
  });

  test("link expirado → 400", async () => {
    await forgot("ana@t.dev");
    const raw = await tokenFromEmail();
    await db.passwordResetToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await req("POST", "/auth/password/reset", { body: { token: raw, password: "nova-senha-123" } })).status).toBe(400);
  });

  test("senha curta → 422", async () => {
    await forgot("ana@t.dev");
    const raw = await tokenFromEmail();
    expect((await req("POST", "/auth/password/reset", { body: { token: raw, password: "123" } })).status).toBe(422);
  });
});

describe("perfil CUSTOMER", () => {
  test("segurado vê só as próprias cotações e não cota", async () => {
    const ana = await token("ana@t.dev");
    const mine = (await (await req("POST", "/quotes", { token: ana, key: "a", body: quotePayload() })).json()) as { id: string };
    const other = (await (
      await req("POST", "/quotes", { token: ana, key: "b", body: quotePayload({ customer: { ...quotePayload().customer, cpf: cpf("987654321") } }) })
    ).json()) as { id: string };

    const passwordHash = await Bun.password.hash("senha123", "argon2id");
    const maria = await db.user.create({ data: { email: "maria@t.dev", name: "Maria", role: "CUSTOMER", passwordHash } });
    await db.customer.updateMany({ where: { cpf: cpf() }, data: { userId: maria.id } });
    const t = await token("maria@t.dev");

    expect((await req("GET", `/quotes/${mine.id}`, { token: t })).status).toBe(200);
    expect((await req("GET", `/quotes/${other.id}`, { token: t })).status).toBe(404);
    expect(((await (await req("GET", "/quotes", { token: t })).json()) as { total: number }).total).toBe(1);
    expect((await req("POST", "/quotes", { token: t, key: "c", body: quotePayload() })).status).toBe(403);
  });
});
