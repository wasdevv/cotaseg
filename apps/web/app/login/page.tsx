"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, session } from "@/lib/api";

export default function LoginPage() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    try {
      const { token } = await api<{ token: string }>("/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: form.get("email"), password: form.get("password") }),
      });
      session.set(token);
      router.push("/");
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <form onSubmit={onSubmit} className="mx-auto mt-24 flex max-w-sm flex-col gap-3">
      <h1 className="text-2xl font-semibold">cotaseg</h1>
      <input name="email" type="email" defaultValue="ana@cotaseg.dev" className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2" />
      <input name="password" type="password" defaultValue="senha123" className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2" />
      {error && <p className="text-sm text-red-400">{error}</p>}
      <button className="rounded bg-emerald-600 px-3 py-2 font-medium hover:bg-emerald-500">Entrar</button>
    </form>
  );
}
