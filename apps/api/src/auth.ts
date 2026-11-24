import { SignJWT, jwtVerify } from "jose";
import type { Role } from "@cotaseg/database";
import { problem } from "./http";

export interface AuthUser {
  id: string;
  role: Role;
}

export function tokens(secret: string) {
  const key = new TextEncoder().encode(secret);
  return {
    sign: (u: AuthUser) =>
      new SignJWT({ role: u.role }).setProtectedHeader({ alg: "HS256" }).setSubject(u.id).setIssuedAt().setExpirationTime("15m").sign(key),

    /** Devolve o usuário ou a Response de erro pronta (401). */
    async verify(request: Request): Promise<AuthUser | Response> {
      const header = request.headers.get("authorization") ?? "";
      const token = header.startsWith("Bearer ") ? header.slice(7) : null;
      if (!token) return problem(401, "token ausente");
      try {
        const { payload } = await jwtVerify(token, key, { algorithms: ["HS256"] });
        return { id: payload.sub!, role: payload.role as Role };
      } catch {
        return problem(401, "token inválido ou expirado");
      }
    },
  };
}

/**
 * Limite de tentativas de login por e-mail (janela deslizante, em memória). Com mais de uma
 * instância da API isso iria para o Redis — aqui um processo basta e não esconde o comportamento.
 */
export class LoginThrottle {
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
