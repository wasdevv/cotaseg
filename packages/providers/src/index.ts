import { AtlasProvider } from "./atlas";
import { BorealProvider } from "./boreal";
import { CobaltoProvider } from "./cobalto";
import type { InsuranceProvider } from "./types";

export * from "./types";
export { CircuitBreaker, type CircuitState } from "./circuit-breaker";
export { memoryBreaker, redisBreaker, type Breaker, type RedisBreakerOptions } from "./breaker";
export { AtlasProvider, BorealProvider, CobaltoProvider };

/** Registro de adapters. Seguradora nova = uma classe + uma linha aqui + uma linha no seed. */
export function buildProviders(simUrl: string): Map<string, InsuranceProvider> {
  const list: InsuranceProvider[] = [
    new AtlasProvider(simUrl),
    new BorealProvider(simUrl),
    new CobaltoProvider(simUrl),
  ];
  return new Map(list.map((p) => [p.code, p]));
}
