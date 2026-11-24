"use client";

import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { logout as apiLogout, refreshSession, type Role, type SessionUser } from "@/lib/api";

const AuthContext = createContext<{ user: SessionUser; signOut: () => Promise<void> } | null>(null);

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth fora do AuthGate");
  return ctx;
}

export const can = (user: SessionUser, ...roles: Role[]) => roles.includes(user.role);

/** Restaura a sessão pelo cookie de refresh; sem sessão, manda para o login. */
export function AuthGate({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [user, setUser] = useState<SessionUser | null | undefined>(undefined);

  useEffect(() => {
    refreshSession().then((u) => {
      if (!u) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
      setUser(u);
    });
    // Só no primeiro carregamento: dali em diante o cliente renova sozinho no 401.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!user) return <p className="p-8 text-sm text-zinc-500">Carregando sessão…</p>;

  const signOut = async () => {
    await apiLogout();
    router.replace("/login");
  };
  return <AuthContext.Provider value={{ user, signOut }}>{children}</AuthContext.Provider>;
}

/** Bloqueia a página para perfis sem acesso (a API também bloqueia; isto é só para não mostrar tela vazia). */
export function RoleGate({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const { user } = useAuth();
  if (!roles.includes(user.role)) return <p className="text-sm text-zinc-400">Seu perfil não tem acesso a esta página.</p>;
  return <>{children}</>;
}
