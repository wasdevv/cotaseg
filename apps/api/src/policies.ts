import type { Prisma } from "@cotaseg/database";
import type { AuthUser } from "./auth";

export const policyScope = (u: AuthUser): Prisma.PolicyWhereInput =>
  u.role === "ADMIN" ? {} : u.role === "BROKER" ? { brokerId: u.id } : { customer: { userId: u.id } };

export const policyInclude = {
  provider: { select: { code: true, name: true } },
  customer: { select: { id: true, name: true } },
} as const;

/** Cotação vale 30 dias: depois disso o preço não é mais o que a seguradora aceitaria. */
export const QUOTE_VALIDITY_DAYS = 30;
/** Renovação abre a partir de 60 dias do fim da vigência. */
export const RENEWAL_WINDOW_DAYS = 60;
