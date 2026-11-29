"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { COVERAGES, QuoteRequestSchema, type QuoteView } from "@cotaseg/contracts";
import { RoleGate } from "@/components/auth";
import { Button, ErrorBox, Field, Page, Select } from "@/components/ui";
import { post } from "@/lib/api";

const COVERAGE_LABEL: Record<(typeof COVERAGES)[number], string> = {
  COLLISION: "Colisão",
  THEFT: "Roubo e furto",
  THIRD_PARTY: "Terceiros",
  GLASS: "Vidros",
  ROADSIDE: "Assistência 24h",
};

export default function NewQuotePage() {
  const router = useRouter();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  // Uma chave por formulário: duplo clique ou reenvio após timeout não cria cotação duplicada.
  const key = useRef(crypto.randomUUID());

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const payload = {
      customer: { name: f.get("name"), cpf: f.get("cpf"), birthDate: f.get("birthDate"), cep: f.get("cep") },
      vehicle: { model: f.get("model"), year: Number(f.get("year")), usage: f.get("usage") },
      coverages: f.getAll("coverages"),
    };
    // Mesmo schema da API: o erro aparece no campo antes de ir para a rede.
    const parsed = QuoteRequestSchema.safeParse(payload);
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [i.path.join("."), i.message])));
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      const quote = await post<QuoteView>("/quotes", payload, { "idempotency-key": key.current });
      router.push(`/quotes/${quote.id}`);
    } catch (err) {
      setErrors({ form: (err as Error).message });
      setSubmitting(false);
    }
  }

  return (
    <RoleGate roles={["BROKER"]}>
      <Page title="Nova cotação">
        <form onSubmit={onSubmit} className="grid max-w-3xl gap-4 sm:grid-cols-2" noValidate>
          <Field label="Nome do segurado" name="name" className="sm:col-span-2" error={errors["customer.name"]} />
          <Field label="CPF" name="cpf" placeholder="000.000.000-00" inputMode="numeric" error={errors["customer.cpf"]} />
          <Field label="Nascimento" name="birthDate" type="date" error={errors["customer.birthDate"]} />
          <Field label="CEP" name="cep" placeholder="00000-000" inputMode="numeric" error={errors["customer.cep"]} />
          <Field label="Modelo do veículo" name="model" error={errors["vehicle.model"]} />
          <Field label="Ano" name="year" type="number" defaultValue={new Date().getFullYear() - 3} error={errors["vehicle.year"]} />
          <Select label="Uso" name="usage" defaultValue="PERSONAL">
            <option value="PERSONAL">Particular</option>
            <option value="WORK">Trabalho</option>
            <option value="RIDESHARE">Aplicativo</option>
          </Select>
          <fieldset className="sm:col-span-2">
            <legend className="mb-2 text-sm text-zinc-300">Coberturas</legend>
            <div className="flex flex-wrap gap-4 text-sm">
              {COVERAGES.map((c) => (
                <label key={c} className="flex items-center gap-2">
                  <input type="checkbox" name="coverages" value={c} defaultChecked={c === "COLLISION" || c === "THEFT"} />
                  {COVERAGE_LABEL[c]}
                </label>
              ))}
            </div>
            {errors.coverages && <p className="mt-1 text-xs text-red-400">{errors.coverages}</p>}
          </fieldset>
          <div className="sm:col-span-2">
            <ErrorBox message={errors.form ?? null} />
          </div>
          <Button disabled={submitting} className="sm:col-span-2">
            {submitting ? "Enviando…" : "Cotar em todas as seguradoras"}
          </Button>
        </form>
      </Page>
    </RoleGate>
  );
}
