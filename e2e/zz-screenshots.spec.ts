import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * Roda por último (ordem alfabética, um worker): usa os dados que os outros cenários criaram
 * e grava os prints do README. Só no projeto desktop.
 */
test.skip(({ isMobile }) => isMobile, "prints só no desktop");

test("prints do README", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await signIn(page, "ana@cotaseg.dev");
  await page.goto("/");
  await expect(page.getByText("Desempenho por seguradora")).toBeVisible();
  await page.screenshot({ path: "docs/screenshots/painel.png", fullPage: true });

  await page.goto("/quotes");
  await page.getByRole("link", { name: "Pedro Lins" }).click();
  await expect(page.locator("tr", { hasText: "Cobalto" }).getByText("HTTP 503")).toBeVisible();
  await page.screenshot({ path: "docs/screenshots/cotacao.png", fullPage: true });

  await page.goto("/policies");
  await page.locator("tbody tr").first().getByRole("link").click();
  await expect(page.getByText("Parcelas")).toBeVisible();
  await page.screenshot({ path: "docs/screenshots/apolice.png", fullPage: true });
});
