import { describe, expect, test } from "bun:test";
import { CircuitBreaker } from "@cotaseg/providers";

describe("CircuitBreaker", () => {
  const setup = () => {
    let now = 0;
    const cb = new CircuitBreaker(3, 1_000, () => now);
    return { cb, advance: (ms: number) => (now += ms) };
  };

  test("abre após N falhas seguidas e recusa chamadas", () => {
    const { cb } = setup();
    for (let i = 0; i < 3; i++) cb.onFailure();
    expect(cb.current).toBe("OPEN");
    expect(cb.tryAcquire()).toBe(false);
  });

  test("sucesso no meio zera a contagem", () => {
    const { cb } = setup();
    cb.onFailure();
    cb.onFailure();
    cb.onSuccess();
    cb.onFailure();
    expect(cb.current).toBe("CLOSED");
  });

  test("depois do cooldown libera uma única chamada de teste", () => {
    const { cb, advance } = setup();
    for (let i = 0; i < 3; i++) cb.onFailure();
    advance(1_000);
    expect(cb.current).toBe("HALF_OPEN");
    expect(cb.tryAcquire()).toBe(true);
    expect(cb.tryAcquire()).toBe(false);
  });

  test("teste com falha reabre; com sucesso fecha", () => {
    const { cb, advance } = setup();
    for (let i = 0; i < 3; i++) cb.onFailure();
    advance(1_000);
    cb.tryAcquire();
    cb.onFailure();
    expect(cb.current).toBe("OPEN");

    advance(1_000);
    cb.tryAcquire();
    cb.onSuccess();
    expect(cb.current).toBe("CLOSED");
  });
});
