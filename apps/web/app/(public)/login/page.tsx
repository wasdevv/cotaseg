"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Button, ErrorBox, Field } from "@/components/ui";
import { login } from "@/lib/api";

function LoginForm() {
  const router = useRouter();
  const next = useSearchParams().get("next");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    try {
      const user = await login(String(f.get("email")), String(f.get("password")));
      // Só caminho interno: `next` vindo da URL nunca vira redirecionamento para outro site.
      const safeNext = next?.startsWith("/") && !next.startsWith("//") ? next : null;
      router.replace(safeNext ?? (user.role === "CUSTOMER" ? "/policies" : "/"));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-3">
      <Field label="E-mail" name="email" type="email" autoComplete="username" required defaultValue="ana@cotaseg.dev" />
      <Field label="Senha" name="password" type="password" autoComplete="current-password" required />
      <ErrorBox message={error} />
      <Button type="submit" disabled={busy} className="w-full">
        {busy ? "Entrando…" : "Entrar"}
      </Button>
      <p className="text-center text-sm">
        <Link href="/forgot" className="text-zinc-400 hover:text-zinc-200">
          Esqueci a senha
        </Link>
      </p>
    </form>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
