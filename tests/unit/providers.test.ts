import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { buildProviders, ProviderError, type ProviderQuoteInput } from "@cotaseg/providers";
import { startSim } from "../helpers";

const sim = startSim();
const providers = buildProviders(sim.url);
const input: ProviderQuoteInput = {
  cpf: "52998224725",
  birthDate: "1990-05-10",
  cep: "01310100",
  vehicle: { model: "Onix", year: 2021, usage: "PERSONAL" },
  coverages: ["COLLISION", "THEFT"],
};
const quote = (code: string, i = input, ms = 3_000) => providers.get(code)!.getQuote(i, AbortSignal.timeout(ms));

beforeEach(() => sim.reset());
afterAll(() => sim.stop());

describe("adapters normalizam três contratos diferentes para centavos inteiros", () => {
  test.each(["atlas", "boreal", "cobalto"])("%s", async (code) => {
    const out = await quote(code);
    expect(out.kind).toBe("quoted");
    if (out.kind !== "quoted") return;
    expect(Number.isInteger(out.premiumCents)).toBe(true);
    expect(out.premiumCents).toBeGreaterThan(0);
    expect(out.installments).toBeGreaterThan(0);
  });
});

test("Boreal recusa carro de aplicativo como DECLINED, não como erro", async () => {
  const out = await quote("boreal", { ...input, vehicle: { ...input.vehicle, usage: "RIDESHARE" } });
  expect(out).toEqual({ kind: "declined", reason: expect.stringContaining("aplicativo") });
});

test("503 vira erro transitório (vale retry)", async () => {
  await sim.chaos({ provider: "atlas", down: true });
  const err = await quote("atlas").catch((e) => e);
  expect(err).toBeInstanceOf(ProviderError);
  expect(err.transient).toBe(true);
});

test("timeout vira erro transitório", async () => {
  await sim.chaos({ provider: "atlas", extraLatencyMs: 500 });
  const err = await quote("atlas", input, 100).catch((e) => e);
  expect(err).toBeInstanceOf(ProviderError);
  expect(err.message).toBe("timeout");
  expect(err.transient).toBe(true);
});
