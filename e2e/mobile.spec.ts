import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

for (const path of ["/", "/quotes", "/quotes/new", "/policies", "/reports"]) {
  test(`sem rolagem horizontal a 390px: ${path}`, async ({ page }) => {
    await signIn(page, "ana@cotaseg.dev");
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
}
