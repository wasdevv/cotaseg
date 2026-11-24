import { describe, expect, test } from "bun:test";
import { addMonths, signWebhook, splitInstallments, verifyWebhook } from "@cotaseg/billing";

describe("splitInstallments", () => {
  test("soma exata, resto na primeira parcela", () => {
    const rows = splitInstallments(100_001, 3, new Date("2026-01-10"));
    expect(rows.map((r) => r.amountCents)).toEqual([33_335, 33_333, 33_333]);
    expect(rows.reduce((a, r) => a + r.amountCents, 0)).toBe(100_001);
  });

  test("vencimentos mensais respeitam fim de mês", () => {
    expect(addMonths(new Date("2026-01-31"), 1).toISOString().slice(0, 10)).toBe("2026-02-28");
    expect(addMonths(new Date("2026-01-31"), 2).toISOString().slice(0, 10)).toBe("2026-03-31");
    expect(addMonths(new Date("2026-11-15"), 3).toISOString().slice(0, 10)).toBe("2027-02-15");
  });

  test("entrada inválida lança", () => {
    expect(() => splitInstallments(0, 3, new Date())).toThrow();
    expect(() => splitInstallments(100, 0, new Date())).toThrow();
    expect(() => splitInstallments(10.5, 2, new Date())).toThrow();
  });
});

describe("assinatura de webhook", () => {
  const body = JSON.stringify({ id: "evt_1", type: "charge.paid" });

  test("aceita assinatura válida", () => {
    expect(verifyWebhook("s3cret", body, signWebhook("s3cret", body))).toBe(true);
  });

  test("recusa corpo alterado, segredo errado, cabeçalho ausente ou malformado", () => {
    const sig = signWebhook("s3cret", body);
    expect(verifyWebhook("s3cret", body.replace("paid", "fail"), sig)).toBe(false);
    expect(verifyWebhook("outro", body, sig)).toBe(false);
    expect(verifyWebhook("s3cret", body, null)).toBe(false);
    expect(verifyWebhook("s3cret", body, "lixo")).toBe(false);
  });

  test("recusa assinatura velha (replay) fora da tolerância", () => {
    const old = Math.floor(Date.now() / 1000) - 600;
    expect(verifyWebhook("s3cret", body, signWebhook("s3cret", body, old))).toBe(false);
  });
});
