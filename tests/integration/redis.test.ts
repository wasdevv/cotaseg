import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { RedisClient } from "bun";
import { redisBreaker } from "@cotaseg/providers";
import { RedisLoginThrottle, sha256 } from "../../apps/api/src/auth";
import { client, makeApp, resetDb } from "../helpers";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";
const redis = new RedisClient(REDIS_URL);

async function flush(pattern: string) {
  const keys = (await redis.send("KEYS", [pattern])) as string[];
  if (keys.length) await redis.send("DEL", keys);
}

afterAll(() => redis.close());

describe("circuit breaker compartilhado entre workers", () => {
  let prefix: string;
  beforeEach(() => {
    prefix = `t${crypto.randomUUID().slice(0, 8)}`;
  });
  // Dois "workers": instâncias distintas, mesmo Redis, mesma seguradora.
  const pair = (o: { cooldownMs?: number; probeTtlMs?: number } = {}) => [
    redisBreaker(new RedisClient(REDIS_URL), "atlas", { prefix, failureThreshold: 4, cooldownMs: 300, probeTtlMs: 2_000, ...o }),
    redisBreaker(new RedisClient(REDIS_URL), "atlas", { prefix, failureThreshold: 4, cooldownMs: 300, probeTtlMs: 2_000, ...o }),
  ] as const;

  test("falhas vistas por workers diferentes somam e abrem o circuito para todos", async () => {
    const [a, b] = pair();
    await a.onFailure();
    await b.onFailure();
    await a.onFailure();
    expect(await b.state()).toBe("CLOSED");
    await b.onFailure();
    expect(await a.state()).toBe("OPEN");
    expect(await a.tryAcquire()).toBe(false);
    expect(await b.tryAcquire()).toBe(false);
  });

  test("depois do cooldown, UMA chamada de teste no conjunto; sucesso fecha para todos", async () => {
    const [a, b] = pair();
    for (let i = 0; i < 4; i++) await a.onFailure();
    await Bun.sleep(350);
    expect(await a.state()).toBe("HALF_OPEN");
    const got = await Promise.all([a.tryAcquire(), b.tryAcquire(), a.tryAcquire(), b.tryAcquire()]);
    expect(got.filter(Boolean)).toHaveLength(1);
    await a.onSuccess();
    expect(await b.state()).toBe("CLOSED");
    expect(await b.tryAcquire()).toBe(true);
  });

  test("chamada de teste que falha reabre; trava da sonda expira se o worker sumir", async () => {
    const [a, b] = pair({ probeTtlMs: 200 });
    for (let i = 0; i < 4; i++) await a.onFailure();
    await Bun.sleep(350);
    expect(await a.tryAcquire()).toBe(true); // a sonda é do "worker" a, que morre sem responder
    expect(await b.tryAcquire()).toBe(false);
    await Bun.sleep(250);
    expect(await b.tryAcquire()).toBe(true); // trava expirou: outro worker testa
    await b.onFailure();
    expect(await a.state()).toBe("OPEN");
  });

  test("Redis fora: avisa e segue com circuito local, sem derrubar a cotação", async () => {
    const errors: unknown[] = [];
    const dead = redisBreaker(new RedisClient("redis://localhost:1", { connectionTimeout: 200, autoReconnect: false }), "atlas", {
      prefix,
      failureThreshold: 2,
      onRedisError: (e) => errors.push(e),
    });
    expect(await dead.tryAcquire()).toBe(true);
    await dead.onFailure();
    await dead.onFailure();
    expect(await dead.tryAcquire()).toBe(false); // o circuito local abriu
    expect(errors.length).toBeGreaterThan(0);
  });
});

describe("limite de login compartilhado entre réplicas da API", () => {
  beforeEach(async () => {
    await resetDb();
    await flush("cotaseg:login:*");
  });

  test("tentativas em réplicas diferentes somam: 3 numa + 2 noutra bloqueiam as duas", async () => {
    const throttle = () => new RedisLoginThrottle(new RedisClient(REDIS_URL));
    const a = client(makeApp({}, { throttle: throttle() }));
    const b = client(makeApp({}, { throttle: throttle() }));
    const wrong = { body: { email: "ana@t.dev", password: "errada" } };
    for (let i = 0; i < 3; i++) expect((await a.req("POST", "/auth/login", wrong)).status).toBe(401);
    for (let i = 0; i < 2; i++) expect((await b.req("POST", "/auth/login", wrong)).status).toBe(401);
    expect((await a.req("POST", "/auth/login", { body: { email: "ana@t.dev", password: "senha123" } })).status).toBe(429);
    expect((await b.req("POST", "/auth/login", { body: { email: "ana@t.dev", password: "senha123" } })).status).toBe(429);
  });

  test("login certo zera o contador; a chave no Redis não contém o e-mail", async () => {
    const t = new RedisLoginThrottle(new RedisClient(REDIS_URL));
    await t.fail("Ana@T.dev");
    const keys = (await redis.send("KEYS", ["cotaseg:login:*"])) as string[];
    expect(keys).toEqual([`cotaseg:login:${sha256("ana@t.dev")}`]);
    expect(keys[0]).not.toContain("ana");
    await t.reset("ana@t.dev");
    expect(await redis.send("EXISTS", [keys[0]!])).toBe(0);
  });

  test("Redis fora: cai para o limite local em vez de liberar tudo", async () => {
    const errors: unknown[] = [];
    const t = new RedisLoginThrottle(new RedisClient("redis://localhost:1", { connectionTimeout: 200, autoReconnect: false }), 2, 60_000, (e) => errors.push(e));
    await t.fail("x@t.dev");
    await t.fail("x@t.dev");
    expect(await t.blocked("x@t.dev")).toBe(true);
    expect(errors.length).toBeGreaterThan(0);
  });
});
