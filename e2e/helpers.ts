import { expect, type Page } from "@playwright/test";
import { createDb } from "@cotaseg/database";

export const db = createDb("postgresql://cotaseg:cotaseg@localhost:5434/cotaseg_e2e");
export const SIM = "http://localhost:4200";

export async function signIn(page: Page, email: string, password = "senha123") {
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha").fill(password);
  await page.getByRole("button", { name: "Entrar" }).click();
  // Espera sair do login e a sessão carregar (no mobile o botão Sair fica no menu recolhido).
  await expect(page).not.toHaveURL(/\/login/);
  await expect(page.getByText("Carregando sessão…")).toHaveCount(0);
}

/** CPF válido a partir de 9 dígitos (cada teste usa um segurado diferente). */
export function cpf(base: string) {
  const d = base.split("").map(Number);
  for (const len of [9, 10]) {
    const sum = d.slice(0, len).reduce((a, n, i) => a + n * (len + 1 - i), 0);
    const r = (sum * 10) % 11;
    d.push(r === 10 ? 0 : r);
  }
  return d.join("");
}

export async function newQuote(page: Page, name: string, cpfBase: string) {
  await page.goto("/quotes/new");
  await page.getByLabel("Nome do segurado").fill(name);
  await page.getByLabel("CPF").fill(cpf(cpfBase));
  await page.getByLabel("Nascimento").fill("1988-04-12");
  await page.getByLabel("CEP").fill("01310-100");
  await page.getByLabel("Modelo do veículo").fill("Onix 1.0");
  await page.getByRole("button", { name: "Cotar em todas as seguradoras" }).click();
  await expect(page).toHaveURL(/\/quotes\/[0-9a-f-]{36}$/);
  await expect(page.getByText("concluída")).toBeVisible();
}

export const chaos = (body: Record<string, unknown>) =>
  fetch(`${SIM}/__chaos`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
