import { beforeEach, describe, expect, test } from "bun:test";
import { client, cpf, db, makeApp, quotePayload, resetDb } from "../helpers";

const app = makeApp();
const { req, token } = client(app);
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0x25, 0x45, 0x4f, 0x46]);

async function customerOf(brokerEmail: string, base = "123456789") {
  const t = await token(brokerEmail);
  const body = quotePayload({ customer: { ...quotePayload().customer, cpf: cpf(base) } });
  await req("POST", "/quotes", { token: t, key: crypto.randomUUID(), body });
  return { t, customer: await db.customer.findFirstOrThrow({ where: { cpf: cpf(base), broker: { email: brokerEmail } } }) };
}

function upload(t: string, customerId: string, bytes: Uint8Array<ArrayBuffer>, kind = "CNH", name = "cnh.pdf") {
  const form = new FormData();
  form.append("kind", kind);
  form.append("file", new File([bytes], name, { type: "application/pdf" }));
  return req("POST", `/customers/${customerId}/documents`, { token: t, body: form });
}

beforeEach(resetDb);

describe("cadastro", () => {
  test("lista e busca por nome ou CPF dentro da carteira do corretor", async () => {
    const { t } = await customerOf("ana@t.dev");
    await customerOf("bruno@t.dev", "987654321");
    const all = (await (await req("GET", "/customers", { token: t })).json()) as { total: number };
    expect(all.total).toBe(1);
    expect(((await (await req("GET", "/customers?q=mari", { token: t })).json()) as { total: number }).total).toBe(1);
    expect(((await (await req("GET", `/customers?q=${cpf().slice(0, 5)}`, { token: t })).json()) as { total: number }).total).toBe(1);
    expect(((await (await req("GET", "/customers?q=zzz", { token: t })).json()) as { total: number }).total).toBe(0);
  });

  test("edição grava antes/depois na auditoria e aparece no histórico", async () => {
    const { t, customer } = await customerOf("ana@t.dev");
    const res = await req("PATCH", `/customers/${customer.id}`, { token: t, body: { email: "Maria@Ex.com", phone: "11999998888" } });
    expect(res.status).toBe(200);
    const detail = (await (await req("GET", `/customers/${customer.id}`, { token: t })).json()) as {
      email: string;
      history: { action: string; metadata: { before: Record<string, unknown>; after: Record<string, unknown> } }[];
    };
    expect(detail.email).toBe("maria@ex.com");
    expect(detail.history[0]!.action).toBe("customer.update");
    expect(detail.history[0]!.metadata.before).toEqual({ email: null, phone: null });
  });

  test("telefone inválido → 422", async () => {
    const { t, customer } = await customerOf("ana@t.dev");
    expect((await req("PATCH", `/customers/${customer.id}`, { token: t, body: { phone: "abc" } })).status).toBe(422);
  });

  test("cliente de outro corretor → 404 em leitura e escrita", async () => {
    const { customer } = await customerOf("bruno@t.dev");
    const ana = await token("ana@t.dev");
    expect((await req("GET", `/customers/${customer.id}`, { token: ana })).status).toBe(404);
    expect((await req("PATCH", `/customers/${customer.id}`, { token: ana, body: { name: "Hack" } })).status).toBe(404);
  });

  test("remoção é lógica e uma nova cotação traz o cliente de volta", async () => {
    const { t, customer } = await customerOf("ana@t.dev");
    expect((await req("DELETE", `/customers/${customer.id}`, { token: t })).status).toBe(200);
    expect((await req("GET", `/customers/${customer.id}`, { token: t })).status).toBe(404);
    expect(await db.customer.count()).toBe(1);

    await req("POST", "/quotes", { token: t, key: "again", body: quotePayload() });
    expect((await req("GET", `/customers/${customer.id}`, { token: t })).status).toBe(200);
  });
});

describe("convite do segurado", () => {
  test("sem e-mail → 422; com e-mail cria conta CUSTOMER, manda link e o segurado entra", async () => {
    const { t, customer } = await customerOf("ana@t.dev");
    expect((await req("POST", `/customers/${customer.id}/invite`, { token: t })).status).toBe(422);

    await req("PATCH", `/customers/${customer.id}`, { token: t, body: { email: "maria@ex.com" } });
    expect((await req("POST", `/customers/${customer.id}/invite`, { token: t })).status).toBe(200);
    expect((await req("POST", `/customers/${customer.id}/invite`, { token: t })).status).toBe(409);

    const mail = await db.email.findFirstOrThrow({ where: { to: "maria@ex.com" } });
    const raw = /token=([\w-]+)/.exec(mail.text)![1]!;
    expect((await req("POST", "/auth/password/reset", { body: { token: raw, password: "minha-senha-1" } })).status).toBe(200);

    const login = await req("POST", "/auth/login", { body: { email: "maria@ex.com", password: "minha-senha-1" } });
    expect(login.status).toBe(200);
    const { token: mt, user } = (await login.json()) as { token: string; user: { role: string } };
    expect(user.role).toBe("CUSTOMER");
    expect((await req("GET", `/customers/${customer.id}`, { token: mt })).status).toBe(200);
    expect((await req("GET", "/customers", { token: mt })).status).toBe(403);
  });

  test("e-mail de usuário interno não vira conta de segurado", async () => {
    const { t, customer } = await customerOf("ana@t.dev");
    await req("PATCH", `/customers/${customer.id}`, { token: t, body: { email: "bruno@t.dev" } });
    expect((await req("POST", `/customers/${customer.id}/invite`, { token: t })).status).toBe(409);
  });
});

describe("documentos", () => {
  test("upload de PDF, download por URL assinada com o mesmo conteúdo", async () => {
    const { t, customer } = await customerOf("ana@t.dev");
    const res = await upload(t, customer.id, PDF);
    expect(res.status).toBe(201);
    const doc = (await res.json()) as { id: string; contentType: string; storageKey?: string };
    expect(doc.contentType).toBe("application/pdf");
    expect(doc.storageKey).toBeUndefined();

    const { url } = (await (await req("GET", `/customers/${customer.id}/documents/${doc.id}/url`, { token: t })).json()) as { url: string };
    const dl = await app.handle(new Request(url));
    expect(dl.status).toBe(200);
    expect(new Uint8Array(await dl.arrayBuffer())).toEqual(PDF);
  });

  test("URL adulterada ou vencida → 403", async () => {
    const { t, customer } = await customerOf("ana@t.dev");
    const doc = (await (await upload(t, customer.id, PDF)).json()) as { id: string };
    const { url } = (await (await req("GET", `/customers/${customer.id}/documents/${doc.id}/url`, { token: t })).json()) as { url: string };

    const tampered = url.replace(/sig=[^&]+/, "sig=AAAA");
    expect((await app.handle(new Request(tampered))).status).toBe(403);
    const expired = url.replace(/exp=\d+/, "exp=1000");
    expect((await app.handle(new Request(expired))).status).toBe(403);
  });

  test("tipo decidido pelos bytes: texto com nome .pdf → 415", async () => {
    const { t, customer } = await customerOf("ana@t.dev");
    expect((await upload(t, customer.id, new TextEncoder().encode("não sou pdf"), "CNH", "falso.pdf")).status).toBe(415);
  });

  test("kind inválido → 422; cliente de outro corretor → 404", async () => {
    const { t, customer } = await customerOf("ana@t.dev");
    expect((await upload(t, customer.id, PDF, "PASSAPORTE")).status).toBe(422);
    const bruno = await token("bruno@t.dev");
    expect((await upload(bruno, customer.id, PDF)).status).toBe(404);
  });

  test("documento removido some da ficha e não gera mais URL", async () => {
    const { t, customer } = await customerOf("ana@t.dev");
    const doc = (await (await upload(t, customer.id, PDF)).json()) as { id: string };
    expect((await req("DELETE", `/customers/${customer.id}/documents/${doc.id}`, { token: t })).status).toBe(200);
    expect((await req("GET", `/customers/${customer.id}/documents/${doc.id}/url`, { token: t })).status).toBe(404);
  });
});
