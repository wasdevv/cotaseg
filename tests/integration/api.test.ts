import { beforeEach, describe, expect, test } from "bun:test";
import { createApp } from "../../apps/api/src/app";
import { cpf, db, quotePayload, resetDb } from "../helpers";

const app = createApp({ db, jwtSecret: "test-secret" });

const req = (method: string, path: string, opts: { token?: string; body?: unknown; key?: string } = {}) =>
  app.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.key ? { "idempotency-key": opts.key } : {}),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }),
  );

async function login(email: string) {
  const res = await req("POST", "/auth/login", { body: { email, password: "senha123" } });
  return ((await res.json()) as { token: string }).token;
}

beforeEach(resetDb);

describe("autenticação", () => {
  test("credenciais inválidas → 401", async () => {
    const res = await req("POST", "/auth/login", { body: { email: "ana@t.dev", password: "errada" } });
    expect(res.status).toBe(401);
  });

  test("6ª tentativa errada seguida → 429, mesmo com a senha certa", async () => {
    // Instância própria: o throttle vive na memória do app e não pode vazar para os outros testes.
    const isolated = createApp({ db, jwtSecret: "test-secret" });
    const attempt = (password: string) =>
      isolated.handle(
        new Request("http://localhost/auth/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "bruno@t.dev", password }),
        }),
      );
    for (let i = 0; i < 5; i++) expect((await attempt("x")).status).toBe(401);
    expect((await attempt("senha123")).status).toBe(429);
  });

  test("sem token → 401; token adulterado → 401", async () => {
    expect((await req("GET", "/quotes")).status).toBe(401);
    const token = await login("ana@t.dev");
    expect((await req("GET", "/quotes", { token: token.slice(0, -2) + "xx" })).status).toBe(401);
  });

  test("login grava auditoria", async () => {
    await login("ana@t.dev");
    expect(await db.auditLog.count({ where: { action: "auth.login" } })).toBe(1);
  });
});

describe("POST /quotes", () => {
  test("cria cotação, um resultado por seguradora ativa e um evento de outbox por resultado", async () => {
    const token = await login("ana@t.dev");
    const res = await req("POST", "/quotes", { token, key: "k1", body: quotePayload() });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; status: string; results: unknown[] };
    expect(body.status).toBe("PROCESSING");
    expect(body.results).toHaveLength(3);
    expect(await db.outboxEvent.count()).toBe(3);
  });

  test("seguradora desativada não entra na cotação", async () => {
    await db.insuranceProvider.update({ where: { code: "boreal" }, data: { active: false } });
    const token = await login("ana@t.dev");
    const body = (await (await req("POST", "/quotes", { token, key: "k1", body: quotePayload() })).json()) as {
      results: { providerCode: string }[];
    };
    expect(body.results.map((r) => r.providerCode).sort()).toEqual(["atlas", "cobalto"]);
  });

  test("CPF inválido → 422 apontando o campo", async () => {
    const token = await login("ana@t.dev");
    const payload = quotePayload();
    payload.customer = { ...(payload.customer as object), cpf: "12345678900" } as never;
    const res = await req("POST", "/quotes", { token, key: "k1", body: payload });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { details: { fieldErrors: Record<string, string[]> } };
    expect(JSON.stringify(body.details)).toContain("CPF inválido");
  });

  test("sem Idempotency-Key → 400", async () => {
    const token = await login("ana@t.dev");
    expect((await req("POST", "/quotes", { token, body: quotePayload() })).status).toBe(400);
  });

  test("mesma chave e mesmo corpo devolve a mesma cotação sem processar de novo", async () => {
    const token = await login("ana@t.dev");
    const a = await req("POST", "/quotes", { token, key: "k1", body: quotePayload() });
    const b = await req("POST", "/quotes", { token, key: "k1", body: quotePayload() });
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    expect(((await a.json()) as { id: string }).id).toBe(((await b.json()) as { id: string }).id);
    expect(await db.quote.count()).toBe(1);
    expect(await db.outboxEvent.count()).toBe(3);
  });

  test("requisições simultâneas com a mesma chave geram uma cotação só", async () => {
    const token = await login("ana@t.dev");
    const results = await Promise.all(
      Array.from({ length: 5 }, () => req("POST", "/quotes", { token, key: "same", body: quotePayload() })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(await db.quote.count()).toBe(1);
  });

  test("mesma chave com corpo diferente → 409", async () => {
    const token = await login("ana@t.dev");
    await req("POST", "/quotes", { token, key: "k1", body: quotePayload() });
    const res = await req("POST", "/quotes", {
      token,
      key: "k1",
      body: quotePayload({ coverages: ["GLASS"] }),
    });
    expect(res.status).toBe(409);
  });

  test("a chave é por corretor: a mesma chave de outro corretor cria outra cotação", async () => {
    const ana = await login("ana@t.dev");
    const bruno = await login("bruno@t.dev");
    await req("POST", "/quotes", { token: ana, key: "k1", body: quotePayload() });
    const res = await req("POST", "/quotes", { token: bruno, key: "k1", body: quotePayload() });
    expect(res.status).toBe(201);
  });

  test("ADMIN não cota (perfil sem permissão) → 403", async () => {
    const token = await login("admin@t.dev");
    expect((await req("POST", "/quotes", { token, key: "k1", body: quotePayload() })).status).toBe(403);
  });
});

describe("autorização por recurso", () => {
  test("corretor não vê cotação de outro corretor (404), admin vê", async () => {
    const ana = await login("ana@t.dev");
    const bruno = await login("bruno@t.dev");
    const admin = await login("admin@t.dev");
    const created = (await (await req("POST", "/quotes", { token: ana, key: "k1", body: quotePayload() })).json()) as { id: string };

    expect((await req("GET", `/quotes/${created.id}`, { token: ana })).status).toBe(200);
    expect((await req("GET", `/quotes/${created.id}`, { token: bruno })).status).toBe(404);
    expect((await req("GET", `/quotes/${created.id}`, { token: admin })).status).toBe(200);
  });

  test("listagem do corretor só traz as dele", async () => {
    const ana = await login("ana@t.dev");
    const bruno = await login("bruno@t.dev");
    await req("POST", "/quotes", { token: ana, key: "k1", body: quotePayload() });
    await req("POST", "/quotes", { token: bruno, key: "k1", body: quotePayload({ customer: { ...quotePayload().customer, cpf: cpf("987654321") } }) });
    const list = (await (await req("GET", "/quotes", { token: bruno })).json()) as { total: number };
    expect(list.total).toBe(1);
  });

  test("corretor não administra seguradoras (403); admin desativa e audita", async () => {
    const ana = await login("ana@t.dev");
    const admin = await login("admin@t.dev");
    expect((await req("PATCH", "/admin/providers/boreal", { token: ana, body: { active: false } })).status).toBe(403);
    expect((await req("PATCH", "/admin/providers/boreal", { token: admin, body: { active: false } })).status).toBe(200);
    expect((await db.insuranceProvider.findUnique({ where: { code: "boreal" } }))!.active).toBe(false);
    expect(await db.auditLog.count({ where: { action: "provider.disable" } })).toBe(1);
  });
});
