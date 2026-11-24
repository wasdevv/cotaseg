"use client";

import Link from "next/link";
import { useState } from "react";
import { Button, ErrorBox, Field } from "@/components/ui";
import { post } from "@/lib/api";

export default function ForgotPage() {
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    try {
      await post("/auth/password/forgot", { email: new FormData(e.currentTarget).get("email") });
      setSent(true);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  if (sent) return <p className="text-sm text-zinc-300">Se houver uma conta com esse e-mail, o link de redefinição chega em instantes.</p>;
  return (
    <form onSubmit={onSubmit} className="space-y-3">
      <Field label="E-mail" name="email" type="email" required />
      <ErrorBox message={error} />
      <Button className="w-full">Enviar link</Button>
      <p className="text-center text-sm">
        <Link href="/login" className="text-zinc-400 hover:text-zinc-200">
          Voltar ao login
        </Link>
      </p>
    </form>
  );
}
