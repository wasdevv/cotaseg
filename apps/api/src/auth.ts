import type { RedisClient } from "bun";
import { SignJWT, jwtVerify } from "jose";
import type { PrismaClient, Role } from "@cotaseg/database";
import type { Config } from "./config";
import { problem } from "./http";

export interface AuthUser {
  id: string;
  role: Role;
  sid: string;
}

export const REFRESH_COOKIE = "cotaseg_rt";

export const sha256 = (v: string) => new Bun.CryptoHasher("sha256").update(v).digest("hex");
export const randomToken = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

export function tokens(config: Config) {
  const key = new TextEncoder().encode(config.jwtSecret);
  return {
    sign: (u: AuthUser) =>
      new SignJWT({ role: u.role, sid: u.sid })
        .setProtectedHeader({ alg: "HS256" })
        .setSubject(u.id)
        .setIssuedAt()
        .setExpirationTime(config.accessTtl)
        .sign(key),

    /**
     * Access token é sem estado (15 min): revogar sessão impede o próximo refresh, não o
     * token já emitido. É o trade-off padrão de JWT curto + refresh com estado.
     */
    async verify(request: Request): Promise<AuthUser | Response> {
      const header = request.headers.get("authorization") ?? "";
      const token = header.startsWith("Bearer ") ? header.slice(7) : null;
      if (!token) return problem(401, "token ausente");
      try {
        const { payload } = await jwtVerify(token, key, { algorithms: ["HS256"] });
        return { id: payload.sub!, role: payload.role as Role, sid: payload.sid as string };
      } catch {
        return problem(401, "token inválido ou expirado");
      }
    },
  };
}

export type Tokens = ReturnType<typeof tokens>;

/**
 * Sessões com refresh token rotativo. Cada refresh troca o token; o antigo fica marcado como
 * rotacionado. Se um token rotacionado volta a aparecer, alguém o copiou: a família inteira
 * (todas as gerações daquele login) é revogada e o usuário precisa entrar de novo.
 */
export function sessions(db: PrismaClient, config: Config) {
  const expiry = () => new Date(Date.now() + config.refreshTtlDays * 86_400_000);

  return {
    async create(userId: string, meta: { userAgent: string | null; ip: string | null }) {
      const raw = randomToken();
      const s = await db.session.create({
        data: { userId, familyId: crypto.randomUUID(), tokenHash: sha256(raw), expiresAt: expiry(), ...meta },
      });
      return { session: s, refreshToken: raw };
    },

    async rotate(raw: string, meta: { userAgent: string | null; ip: string | null }) {
      return db.$transaction(async (tx) => {
        const [current] = await tx.$queryRaw<{ id: string; family_id: string; user_id: string; rotated_at: Date | null; revoked_at: Date | null; expires_at: Date }[]>`
          SELECT id, family_id, user_id, rotated_at, revoked_at, expires_at FROM sessions
          WHERE token_hash = ${sha256(raw)} FOR UPDATE`;
        if (!current) return { error: "sessão inválida" as const };
        if (current.rotated_at) {
          await tx.session.updateMany({ where: { familyId: current.family_id, revokedAt: null }, data: { revokedAt: new Date() } });
          await tx.auditLog.create({
            data: { userId: current.user_id, action: "auth.refresh_reuse", resource: "session", resourceId: current.family_id },
          });
          return { error: "reuso de refresh token detectado; sessões revogadas" as const, reuse: true };
        }
        if (current.revoked_at || current.expires_at < new Date()) return { error: "sessão expirada" as const };

        const user = await tx.user.findUnique({ where: { id: current.user_id } });
        if (!user?.active) return { error: "usuário inativo" as const };

        await tx.session.update({ where: { id: current.id }, data: { rotatedAt: new Date() } });
        const next = randomToken();
        const s = await tx.session.create({
          data: { userId: user.id, familyId: current.family_id, tokenHash: sha256(next), expiresAt: expiry(), ...meta },
        });
        return { user, session: s, refreshToken: next };
      });
    },

    revokeByToken: (raw: string) =>
      db.session.updateMany({ where: { tokenHash: sha256(raw), revokedAt: null }, data: { revokedAt: new Date() } }),

    revokeFamily: (userId: string, familyId: string) =>
      db.session.updateMany({ where: { userId, familyId, revokedAt: null }, data: { revokedAt: new Date() } }),

    revokeAll: (userId: string) => db.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } }),

    /** Uma linha por dispositivo: a geração viva de cada família. */
    active: (userId: string) =>
      db.session.findMany({
        where: { userId, revokedAt: null, rotatedAt: null, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: "desc" },
        select: { id: true, familyId: true, userAgent: true, ip: true, createdAt: true },
      }),
  };
}

export interface Throttle {
  blocked(email: string): Promise<boolean> | boolean;
  fail(email: string): Promise<void> | void;
  reset(email: string): Promise<void> | void;
}

/** Limite de tentativas de login por e-mail, janela deslizante na memória deste processo. */
export class LoginThrottle implements Throttle {
  private failures = new Map<string, number[]>();
  constructor(
    private readonly max = 5,
    private readonly windowMs = 15 * 60_000,
  ) {}

  blocked(email: string) {
    return this.recent(email).length >= this.max;
  }
  fail(email: string) {
    this.failures.set(email, [...this.recent(email), Date.now()]);
  }
  reset(email: string) {
    this.failures.delete(email);
  }
  private recent(email: string) {
    const cutoff = Date.now() - this.windowMs;
    return (this.failures.get(email) ?? []).filter((t) => t > cutoff);
  }
}

/**
 * O mesmo limite compartilhado entre réplicas da API: com N instâncias atrás do ALB, a memória
 * local daria N × 5 tentativas. Janela fixa a partir da primeira falha (INCR + PEXPIRE atômicos).
 * Com o Redis fora, cai para o limite local — afrouxa, mas não abre a porta inteira.
 */
export class RedisLoginThrottle implements Throttle {
  private readonly local: LoginThrottle;
  constructor(
    private readonly redis: RedisClient,
    private readonly max = 5,
    private readonly windowMs = 15 * 60_000,
    private readonly onError: (err: unknown) => void = () => {},
  ) {
    this.local = new LoginThrottle(max, windowMs);
  }
  // O e-mail vai como hash na chave: nada de endereço em texto puro no Redis.
  private key = (email: string) => `cotaseg:login:${sha256(email.toLowerCase())}`;

  async blocked(email: string) {
    try {
      return Number((await this.redis.send("GET", [this.key(email)])) ?? 0) >= this.max;
    } catch (err) {
      this.onError(err);
      return this.local.blocked(email);
    }
  }
  async fail(email: string) {
    this.local.fail(email);
    try {
      await this.redis.send("EVAL", [
        "local n = redis.call('INCR', KEYS[1]) if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end return n",
        "1",
        this.key(email),
        String(this.windowMs),
      ]);
    } catch (err) {
      this.onError(err);
    }
  }
  async reset(email: string) {
    this.local.reset(email);
    try {
      await this.redis.send("DEL", [this.key(email)]);
    } catch (err) {
      this.onError(err);
    }
  }
}
