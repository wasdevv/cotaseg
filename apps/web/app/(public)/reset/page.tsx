"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Button, ErrorBox, Field } from "@/components/ui";
import { post } from "@/lib/api";

function ResetForm() {
  const token = useSearchParams().get("token") ?? "";
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if (f.get("password") !== f.get("confirm")) return setError("As senhas não conferem.");
    try {
      await post("/auth/password/reset", { token, password: f.get("password") });
      setDone(true);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  if (done)
    return (
      <p className="text-sm text-zinc-300">
        Senha definida.{" "}
        <Link href="/login" className="text-emerald-400 underline">
          Entrar
        </Link>
      </p>
    );
  return (
    <form onSubmit={onSubmit} className="space-y-3">
      <Field label="Nova senha" name="password" type="password" minLength={8} required autoComplete="new-password" />
      <Field label="Confirme a senha" name="confirm" type="password" minLength={8} required autoComplete="new-password" />
      <ErrorBox message={error} />
      <Button className="w-full">Definir senha</Button>
    </form>
  );
}

export default function ResetPage() {
  return (
    <Suspense>
      <ResetForm />
    </Suspense>
  );
}
