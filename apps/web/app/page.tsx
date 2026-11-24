"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { COVERAGES, QuoteRequestSchema, type QuoteView } from "@cotaseg/contracts";
import { api, session } from "@/lib/api";

const COVERAGE_LABEL: Record<(typeof COVERAGES)[number], string> = {
  COLLISION: "Colisão",
  THEFT: "Roubo e furto",
  THIRD_PARTY: "Terceiros",
  GLASS: "Vidros",
  ROADSIDE: "Assistência 24h",
};

const input = "w-full rounded border border-zinc-700 bg-zinc-900 px-3 py-2";

export default function Home() {
  const router = useRouter();
  const [quotes, setQuotes] = useState<QuoteView[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  // Uma chave por formulário: duplo clique ou reenvio após timeout não cria cotação duplicada.
  const idempotencyKey = useRef(crypto.randomUUID());

  useEffect(() => {
    if (!session.get()) return router.replace("/login");
    api<{ items: QuoteView[] }>("/quotes").then((r) => setQuotes(r.items));
  }, [router]);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const payload = {
      customer: { name: f.get("name"), cpf: f.get("cpf"), birthDate: f.get("birthDate"), cep: f.get("cep") },
      vehicle: { model: f.get("model"), year: Number(f.get("year")), usage: f.get("usage") },
      coverages: f.getAll("coverages"),
    };
    const parsed = QuoteRequestSchema.safeParse(payload);
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [i.path.join("."), i.message])));
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      const quote = await api<QuoteView>("/quotes", {
        method: "POST",
        headers: { "idempotency-key": idempotencyKey.current },
        body: JSON.stringify(payload),
      });
      router.push(`/quotes/${quote.id}`);
    } catch (err) {
      setErrors({ form: (err as Error).message });
      setSubmitting(false);
    }
  }

  const err = (k: string) => errors[k] && <p className="mt-1 text-xs text-red-400">{errors[k]}</p>;

  return (
    <div className="space-y-10">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Nova cotação</h1>
        <button onClick={() => { session.clear(); router.push("/login"); }} className="text-sm text-zinc-400 hover:text-zinc-200">
          Sair
        </button>
      </header>

      <form onSubmit={onSubmit} className="grid gap-4 sm:grid-cols-2">
        <label className="sm:col-span-2">Nome<input name="name" className={input} defaultValue="Maria Souza" />{err("customer.name")}</label>
        <label>CPF<input name="cpf" className={input} placeholder="000.000.000-00" />{err("customer.cpf")}</label>
        <label>Nascimento<input name="birthDate" type="date" className={input} defaultValue="1990-05-10" />{err("customer.birthDate")}</label>
        <label>CEP<input name="cep" className={input} defaultValue="01310-100" />{err("customer.cep")}</label>
        <label>Modelo<input name="model" className={input} defaultValue="Onix 1.0" />{err("vehicle.model")}</label>
        <label>Ano<input name="year" type="number" className={input} defaultValue={2021} />{err("vehicle.year")}</label>
        <label>Uso
          <select name="usage" className={input} defaultValue="PERSONAL">
            <option value="PERSONAL">Particular</option>
            <option value="WORK">Trabalho</option>
            <option value="RIDESHARE">Aplicativo</option>
          </select>
        </label>
        <fieldset className="sm:col-span-2">
          <legend className="mb-2">Coberturas</legend>
          <div className="flex flex-wrap gap-4">
            {COVERAGES.map((c) => (
              <label key={c} className="flex items-center gap-2">
                <input type="checkbox" name="coverages" value={c} defaultChecked={c === "COLLISION" || c === "THEFT"} />
                {COVERAGE_LABEL[c]}
              </label>
            ))}
          </div>
          {err("coverages")}
        </fieldset>
        {err("form")}
        <button disabled={submitting} className="rounded bg-emerald-600 px-3 py-2 font-medium hover:bg-emerald-500 disabled:opacity-50 sm:col-span-2">
          {submitting ? "Enviando…" : "Cotar em todas as seguradoras"}
        </button>
      </form>

      <section>
        <h2 className="mb-3 text-lg font-semibold">Minhas cotações</h2>
        <ul className="divide-y divide-zinc-800">
          {quotes.map((q) => (
            <li key={q.id} className="flex justify-between py-2">
              <Link href={`/quotes/${q.id}`} className="hover:underline">{q.customerName} — {q.vehicle.model} {q.vehicle.year}</Link>
              <span className="text-sm text-zinc-400">{q.status === "COMPLETED" ? "concluída" : "processando"}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
