import type { Prisma, PrismaClient, Role } from "@cotaseg/database";
import { tokens, type AuthUser, type Throttle, type Tokens } from "./auth";
import type { Config } from "./config";
import { problem } from "./http";
import { requestInfo } from "./telemetry";

export interface Deps {
  db: PrismaClient;
  config: Config;
  jwt: Tokens;
  storage: import("./storage").Storage;
  /** Limite de login; padrão em memória. Com várias réplicas, use o RedisLoginThrottle. */
  throttle?: Throttle;
}

export function makeDeps(p: Omit<Deps, "jwt">): Deps {
  return { ...p, jwt: tokens(p.config) };
}

export function guard(d: Deps) {
  return async (request: Request, roles?: Role[]): Promise<AuthUser | Response> => {
    const user = await d.jwt.verify(request);
    if (user instanceof Response) return user;
    if (roles && !roles.includes(user.role)) return problem(403, "perfil sem permissão");
    return user;
  };
}

/** Recorte de dados por perfil: admin vê tudo, corretor a própria carteira, segurado só o que é dele. */
export const customerScope = (u: AuthUser): Prisma.CustomerWhereInput =>
  u.role === "ADMIN" ? {} : u.role === "BROKER" ? { brokerId: u.id } : { userId: u.id };

export const quoteScope = (u: AuthUser): Prisma.QuoteWhereInput =>
  u.role === "ADMIN" ? {} : u.role === "BROKER" ? { brokerId: u.id } : { customer: { userId: u.id } };

/** O request id vira traceId no payload do job: o log do worker se liga ao da requisição que o criou. */
export const traceIdOf = (request: Request) => requestInfo(request)?.id;
