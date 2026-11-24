import { expect, test } from "@playwright/test";
import { chaos, cpf, db, newQuote, signIn } from "./helpers";

test.beforeEach(() => fetch("http://localhost:4200/__chaos/reset", { method: "POST" }));

test("corretor cota nas três seguradoras e contrata a mais barata; apólice ativa e 1ª parcela paga", async ({ page }) => {
  await signIn(page, "ana@cotaseg.dev");
  await newQuote(page, "Joana Prado", "300000001");

  const rows = page.locator("tbody tr");
  await expect(rows).toHaveCount(3);
  await expect(page.getByText("cotado")).toHaveCount(3);

  const cheapest = page.locator("tr", { hasText: "menor preço" });
  await cheapest.getByRole("button", { name: "Contratar" }).click();

  await expect(page).toHaveURL(/\/policies\//);
  await expect(page.getByRole("heading", { name: /Apólice [A-Z]{3}-\d+/ })).toBeVisible();
  await expect(page.getByText("Emitida pela seguradora")).toBeVisible();
  await expect(page.locator("tbody tr").first().getByText("paga")).toBeVisible();
});

test("seguradora fora do ar: as outras cotam e ela aparece como falha com o motivo", async ({ page }) => {
  await chaos({ provider: "cobalto", down: true });
  await signIn(page, "ana@cotaseg.dev");
  await newQuote(page, "Pedro Lins", "300000002");
  const cobalto = page.locator("tr", { hasText: "Cobalto" });
  await expect(cobalto.getByText("falhou")).toBeVisible();
  await expect(cobalto.getByText("HTTP 503")).toBeVisible();
  await expect(page.getByText("cotado")).toHaveCount(2);
});

test("CPF inválido aparece no campo, sem ir para a API", async ({ page }) => {
  await signIn(page, "ana@cotaseg.dev");
  await page.goto("/quotes/new");
  await page.getByLabel("Nome do segurado").fill("Teste CPF");
  await page.getByLabel("CPF").fill("123.456.789-00");
  await page.getByRole("button", { name: "Cotar em todas as seguradoras" }).click();
  await expect(page.getByText("CPF inválido")).toBeVisible();
  await expect(page).toHaveURL(/\/quotes\/new$/);
});

test("corretor vê as próprias cotações, não as de outro corretor", async ({ page }) => {
  await signIn(page, "bruno@cotaseg.dev");
  await newQuote(page, "Cliente do Bruno", "300000003");
  await page.goto("/quotes");
  await expect(page.getByRole("link", { name: "Cliente do Bruno" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Joana Prado" })).toHaveCount(0);
});

test("admin desativa uma seguradora e a cotação seguinte não a consulta", async ({ page, browser }) => {
  await signIn(page, "admin@cotaseg.dev");
  await page.goto("/admin/providers");
  const boreal = page.locator("tr", { hasText: "Boreal" });
  await boreal.getByRole("button", { name: "Desativar" }).click();
  await expect(boreal.getByRole("button", { name: "Ativar" })).toBeVisible();

  const broker = await (await browser.newContext()).newPage();
  await signIn(broker, "ana@cotaseg.dev");
  await newQuote(broker, "Cliente Quatro", "300000004");
  await expect(broker.locator("tbody tr")).toHaveCount(2);
  await expect(broker.getByRole("cell", { name: /Boreal Seguradora/ })).toHaveCount(0);

  await boreal.getByRole("button", { name: "Ativar" }).click();
  await page.goto("/admin/audit");
  await expect(page.getByText("provider.disable")).toBeVisible();
});

test("segurado recebe acesso, define a senha pelo link e vê a própria apólice", async ({ page, browser }) => {
  await signIn(page, "ana@cotaseg.dev");
  await newQuote(page, "Marina Costa", "300000005");
  await page.locator("tr", { hasText: "Atlas" }).getByRole("button", { name: "Contratar" }).click();
  await expect(page.getByText("Emitida pela seguradora")).toBeVisible();

  const customer = await db.customer.findFirstOrThrow({ where: { cpf: cpf("300000005") } });
  await page.goto(`/customers/${customer.id}`);
  await page.getByLabel("E-mail").fill("marina@exemplo.dev");
  await page.getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByText("Cadastro salvo.")).toBeVisible();
  await page.getByRole("button", { name: "Enviar acesso ao segurado" }).click();
  await expect(page.getByText("Convite enviado por e-mail.")).toBeVisible();

  // O e-mail sai pelo worker; o link de definição de senha está no corpo gravado.
  const mail = await db.email.findFirstOrThrow({ where: { to: "marina@exemplo.dev" } });
  const link = /http:\/\/localhost:3300\/reset\?token=[\w-]+/.exec(mail.text)![0];

  const cust = await (await browser.newContext()).newPage();
  await cust.goto(link);
  await cust.getByLabel("Nova senha").fill("marina-senha-1");
  await cust.getByLabel("Confirme a senha").fill("marina-senha-1");
  await cust.getByRole("button", { name: "Definir senha" }).click();
  await expect(cust.getByText("Senha definida.")).toBeVisible();

  await signIn(cust, "marina@exemplo.dev", "marina-senha-1");
  await expect(cust).toHaveURL(/\/policies$/);
  await expect(cust.getByRole("cell", { name: "Marina Costa" })).toBeVisible();
  await expect(cust.getByRole("link", { name: "Clientes" })).toHaveCount(0);
});
