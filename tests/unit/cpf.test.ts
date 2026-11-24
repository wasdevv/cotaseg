import { describe, expect, test } from "bun:test";
import { isValidCpf } from "@cotaseg/contracts";
import { cpf } from "../helpers";

describe("isValidCpf", () => {
  test("aceita CPF válido com e sem máscara", () => {
    const v = cpf("529982247");
    expect(v).toBe("52998224725");
    expect(isValidCpf(v)).toBe(true);
    expect(isValidCpf("529.982.247-25")).toBe(true);
  });

  test("recusa dígito verificador errado, repetidos e tamanho errado", () => {
    expect(isValidCpf("52998224724")).toBe(false);
    expect(isValidCpf("11111111111")).toBe(false);
    expect(isValidCpf("5299822472")).toBe(false);
  });
});
