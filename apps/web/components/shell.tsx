"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import type { Role } from "@/lib/api";
import { useAuth } from "./auth";
import { cx } from "./ui";

const NAV: { href: string; label: string; roles: Role[] }[] = [
  { href: "/", label: "Painel", roles: ["ADMIN", "BROKER"] },
  { href: "/quotes", label: "Cotações", roles: ["ADMIN", "BROKER", "CUSTOMER"] },
  { href: "/customers", label: "Clientes", roles: ["ADMIN", "BROKER"] },
  { href: "/policies", label: "Apólices", roles: ["ADMIN", "BROKER", "CUSTOMER"] },
  { href: "/payments", label: "Pagamentos", roles: ["ADMIN", "BROKER", "CUSTOMER"] },
  { href: "/reports", label: "Relatórios", roles: ["ADMIN", "BROKER"] },
  { href: "/admin/providers", label: "Seguradoras", roles: ["ADMIN"] },
  { href: "/admin/users", label: "Usuários", roles: ["ADMIN"] },
  { href: "/admin/audit", label: "Auditoria", roles: ["ADMIN"] },
  { href: "/admin/health", label: "Operação", roles: ["ADMIN"] },
];

const ROLE_LABEL: Record<Role, string> = { ADMIN: "Administrador", BROKER: "Corretor", CUSTOMER: "Segurado" };

export function Shell({ children }: { children: ReactNode }) {
  const { user, signOut } = useAuth();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const items = NAV.filter((n) => n.roles.includes(user.role));
  const active = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));

  return (
    <div className="min-h-screen md:flex">
      <aside className="border-b border-zinc-800 bg-zinc-900 md:min-h-screen md:w-56 md:shrink-0 md:border-b-0 md:border-r">
        <div className="flex items-center justify-between px-4 py-4">
          <Link href="/" className="text-lg font-semibold">
            cotaseg
          </Link>
          <button className="text-sm text-zinc-400 md:hidden" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            Menu
          </button>
        </div>
        <nav className={cx("flex-col gap-1 px-2 pb-4", open ? "flex" : "hidden md:flex")}>
          {items.map((n) => (
            <Link
              key={n.href}
              href={n.href}
              onClick={() => setOpen(false)}
              className={cx("rounded px-3 py-2 text-sm", active(n.href) ? "bg-zinc-800 text-white" : "text-zinc-400 hover:text-zinc-100")}
            >
              {n.label}
            </Link>
          ))}
          <div className="mt-4 border-t border-zinc-800 px-3 pt-4 text-xs text-zinc-500">
            <p className="text-zinc-300">{user.name}</p>
            <p>{ROLE_LABEL[user.role]}</p>
            <div className="mt-2 flex gap-3">
              <Link href="/account" className="hover:text-zinc-200">
                Conta
              </Link>
              <button onClick={signOut} className="hover:text-zinc-200">
                Sair
              </button>
            </div>
          </div>
        </nav>
      </aside>
      <main className="min-w-0 flex-1 px-4 py-6 md:px-8">{children}</main>
    </div>
  );
}
