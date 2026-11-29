import { RedisClient } from "bun";
import { CircuitBreaker, type CircuitState } from "./circuit-breaker";

/** O que o worker usa: assíncrono, porque a implementação compartilhada mora no Redis. */
export interface Breaker {
  tryAcquire(): Promise<boolean>;
  onSuccess(): Promise<void>;
  onFailure(): Promise<void>;
  state(): Promise<CircuitState>;
}

/** Circuito só deste processo. Bom para um worker; com vários, cada um aprende sozinho. */
export function memoryBreaker(cb = new CircuitBreaker()): Breaker {
  return {
    tryAcquire: async () => cb.tryAcquire(),
    onSuccess: async () => cb.onSuccess(),
    onFailure: async () => cb.onFailure(),
    state: async () => cb.current,
  };
}

// Relógio do próprio Redis (TIME): todos os workers medem o cooldown pelo mesmo relógio.
const NOW = `local t = redis.call('TIME') local now = t[1] * 1000 + math.floor(t[2] / 1000)`;

const ACQUIRE = `${NOW}
local st = redis.call('HGET', KEYS[1], 'state') or 'CLOSED'
if st == 'CLOSED' then return 1 end
if st == 'OPEN' then
  local opened = tonumber(redis.call('HGET', KEYS[1], 'openedAt') or '0')
  if now - opened < tonumber(ARGV[1]) then return 0 end
  redis.call('HSET', KEYS[1], 'state', 'HALF_OPEN')
end
-- Meio-aberto: uma chamada de teste por vez em TODOS os workers. A trava expira sozinha
-- para o circuito não ficar preso se o processo da sonda morrer no meio.
if redis.call('SET', KEYS[2], '1', 'NX', 'PX', ARGV[2]) then return 1 end
return 0`;

const SUCCESS = `redis.call('HSET', KEYS[1], 'state', 'CLOSED', 'failures', 0) redis.call('DEL', KEYS[2]) return 1`;

const FAILURE = `${NOW}
local st = redis.call('HGET', KEYS[1], 'state') or 'CLOSED'
redis.call('DEL', KEYS[2])
if st == 'OPEN' then return 'OPEN' end
if st == 'HALF_OPEN' then
  redis.call('HSET', KEYS[1], 'state', 'OPEN', 'openedAt', now, 'failures', 0)
  return 'OPEN'
end
local f = redis.call('HINCRBY', KEYS[1], 'failures', 1)
if f >= tonumber(ARGV[1]) then
  redis.call('HSET', KEYS[1], 'state', 'OPEN', 'openedAt', now, 'failures', 0)
  return 'OPEN'
end
return 'CLOSED'`;

const STATE = `${NOW}
local st = redis.call('HGET', KEYS[1], 'state') or 'CLOSED'
if st == 'OPEN' and now - tonumber(redis.call('HGET', KEYS[1], 'openedAt') or '0') >= tonumber(ARGV[1]) then return 'HALF_OPEN' end
return st`;

export interface RedisBreakerOptions {
  failureThreshold?: number;
  cooldownMs?: number;
  /** Quanto a trava da chamada de teste dura se ninguém a liberar. */
  probeTtlMs?: number;
  prefix?: string;
  onRedisError?: (err: unknown) => void;
}

/**
 * Circuito compartilhado por todos os workers: as falhas que um vê abrem o circuito para todos.
 * Se o Redis cair, degrada para um circuito local deste processo — proteger a seguradora pela
 * metade é melhor que parar de cotar porque o Redis está fora.
 */
export function redisBreaker(redis: RedisClient, provider: string, o: RedisBreakerOptions = {}): Breaker {
  const threshold = o.failureThreshold ?? 5;
  const cooldown = o.cooldownMs ?? 30_000;
  const probeTtl = o.probeTtlMs ?? 15_000;
  const keys = [`${o.prefix ?? "cotaseg"}:cb:${provider}`, `${o.prefix ?? "cotaseg"}:cb:${provider}:probe`];
  const local = new CircuitBreaker(threshold, cooldown);
  const eval_ = (script: string, ...args: (string | number)[]) => redis.send("EVAL", [script, "2", ...keys, ...args.map(String)]);

  async function guarded<T>(remote: () => Promise<T>, fallback: () => T): Promise<T> {
    try {
      return await remote();
    } catch (err) {
      o.onRedisError?.(err);
      return fallback();
    }
  }

  return {
    tryAcquire: () => guarded(async () => (await eval_(ACQUIRE, cooldown, probeTtl)) === 1, () => local.tryAcquire()),
    onSuccess: () => guarded(async () => void (await eval_(SUCCESS)), () => local.onSuccess()),
    onFailure: () => guarded(async () => void (await eval_(FAILURE, threshold)), () => local.onFailure()),
    state: () => guarded(async () => (await eval_(STATE, cooldown)) as CircuitState, () => local.current),
  };
}
