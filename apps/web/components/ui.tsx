"use client";

import Link from "next/link";
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from "react";

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

export function Page({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{title}</h1>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </header>
      {children}
    </div>
  );
}

export function Card({ title, children, className }: { title?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx("rounded-lg border border-zinc-800 bg-zinc-900 p-4", className)}>
      {title && <h2 className="mb-3 font-semibold text-zinc-200">{title}</h2>}
      {children}
    </section>
  );
}

const btn = {
  primary: "bg-emerald-600 text-white hover:bg-emerald-500",
  secondary: "border border-zinc-700 text-zinc-200 hover:bg-zinc-800",
  danger: "border border-red-800 text-red-300 hover:bg-red-950",
};

export function Button({ variant = "primary", className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof btn }) {
  return <button {...p} className={cx("rounded px-3 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50", btn[variant], className)} />;
}

export function LinkButton({ href, children, variant = "secondary" }: { href: string; children: ReactNode; variant?: keyof typeof btn }) {
  return (
    <Link href={href} className={cx("rounded px-3 py-2 text-sm font-medium", btn[variant])}>
      {children}
    </Link>
  );
}

const field = "w-full rounded border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none";

export function Field({ label, error, className, ...p }: InputHTMLAttributes<HTMLInputElement> & { label: string; error?: string }) {
  return (
    <label className={cx("block text-sm text-zinc-300", className)}>
      {label}
      <input {...p} className={cx(field, "mt-1")} aria-invalid={!!error} />
      {error && <span className="mt-1 block text-xs text-red-400">{error}</span>}
    </label>
  );
}

export function Select({ label, children, className, ...p }: SelectHTMLAttributes<HTMLSelectElement> & { label: string }) {
  return (
    <label className={cx("block text-sm text-zinc-300", className)}>
      {label}
      <select {...p} className={cx(field, "mt-1")}>
        {children}
      </select>
    </label>
  );
}

/** Estado sempre com texto: a cor ajuda, nunca é a única pista. */
const tone = {
  good: "border-emerald-800 bg-emerald-950 text-emerald-300",
  warn: "border-amber-800 bg-amber-950 text-amber-300",
  bad: "border-red-800 bg-red-950 text-red-300",
  neutral: "border-zinc-700 bg-zinc-800 text-zinc-300",
};
const STATUS: Record<string, [string, keyof typeof tone]> = {
  PENDING: ["pendente", "neutral"],
  PROCESSING: ["processando", "warn"],
  RETRYING: ["tentando de novo", "warn"],
  COMPLETED: ["concluída", "good"],
  QUOTED: ["cotado", "good"],
  DECLINED: ["recusado", "neutral"],
  FAILED: ["falhou", "bad"],
  UNAVAILABLE: ["indisponível", "bad"],
  ACTIVE: ["ativa", "good"],
  REJECTED: ["recusada", "bad"],
  CANCELLED: ["cancelada", "neutral"],
  PAID: ["paga", "good"],
  SENT: ["enviado", "good"],
};

export function Status({ value }: { value: string }) {
  const [label, t] = STATUS[value] ?? [value.toLowerCase(), "neutral"];
  return <span className={cx("inline-block rounded border px-2 py-0.5 text-xs", tone[t])}>{label}</span>;
}

export function ErrorBox({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded border border-red-900 bg-red-950/60 px-3 py-2 text-sm text-red-300">
      {message}
    </p>
  );
}

export function Loading() {
  return <p className="text-sm text-zinc-500">Carregando…</p>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-sm text-zinc-500">{children}</p>;
}

export function Table({ head, children }: { head: ReactNode[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[32rem] text-left text-sm">
        <thead className="border-b border-zinc-800 text-xs uppercase tracking-wide text-zinc-500">
          <tr>
            {head.map((h, i) => (
              <th key={i} className="px-2 py-2 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-800">{children}</tbody>
      </table>
    </div>
  );
}

export const Td = ({ children, className }: { children: ReactNode; className?: string }) => <td className={cx("px-2 py-2 align-top", className)}>{children}</td>;

export function Pagination({ page, total, pageSize, onPage }: { page: number; total: number; pageSize: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages === 1) return null;
  return (
    <nav className="flex items-center justify-end gap-2 text-sm text-zinc-400">
      <Button variant="secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Anterior
      </Button>
      <span>
        {page} de {pages}
      </span>
      <Button variant="secondary" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Próxima
      </Button>
    </nav>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-4">
      <p className="text-xs uppercase tracking-wide text-zinc-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums text-zinc-100">{value}</p>
      {hint && <p className="mt-1 text-xs text-zinc-500">{hint}</p>}
    </div>
  );
}
