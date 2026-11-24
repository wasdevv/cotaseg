"use client";

import Link from "next/link";
import { use, useEffect, useState } from "react";
import type { QuoteView, ResultStatus } from "@cotaseg/contracts";
import { api, brl } from "@/lib/api";

const STATUS: Record<ResultStatus, { label: string; cls: string }> = {
  PENDING: { label: "consultando", cls: "text-zinc-400" },
  RETRYING: { label: "tentando de novo", cls: "text-amber-400" },
  QUOTED: { label: "cotado", cls: "text-emerald-400" },
  DECLINED: { label: "recusado", cls: "text-zinc-400" },
  FAILED: { label: "falhou", cls: "text-red-400" },
  UNAVAILABLE: { label: "indisponível", cls: "text-red-400" },
};

export default function QuotePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [quote, setQuote] = useState<QuoteView | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Polling simples enquanto a cotação processa; para sozinho quando conclui.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const q = await api<QuoteView>(`/quotes/${id}`);
        setQuote(q);
        if (q.status === "PROCESSING") timer = setTimeout(tick, 1000);
      } catch (err) {
        setError((err as Error).message);
      }
    };
    tick();
    return () => clearTimeout(timer);
  }, [id]);

  if (error) return <p className="text-red-400">{error}</p>;
  if (!quote) return <p className="text-zinc-400">Carregando…</p>;

  const quoted = quote.results.filter((r) => r.status === "QUOTED").map((r) => r.premiumCents!);
  const best = quoted.length ? Math.min(...quoted) : null;

  return (
    <div className="space-y-6">
      <Link href="/" className="text-sm text-zinc-400 hover:text-zinc-200">← voltar</Link>
      <header>
        <h1 className="text-2xl font-semibold">{quote.customerName}</h1>
        <p className="text-zinc-400">
          {quote.vehicle.model} {quote.vehicle.year} · {quote.status === "COMPLETED" ? "concluída" : "processando…"}
        </p>
      </header>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-zinc-400">
            <tr><th className="py-2">Seguradora</th><th>Status</th><th>Prêmio</th><th>Parcelas</th><th>Tentativas</th><th>Latência</th></tr>
          </thead>
          <tbody className="divide-y divide-zinc-800">
            {quote.results.map((r) => (
              <tr key={r.providerCode} className={r.premiumCents === best ? "bg-emerald-950/40" : ""}>
                <td className="py-2 font-medium">{r.providerName}</td>
                <td className={STATUS[r.status].cls} title={r.error ?? undefined}>
                  {STATUS[r.status].label}{r.error && r.status !== "QUOTED" ? ` — ${r.error}` : ""}
                </td>
                <td>{r.premiumCents != null ? brl(r.premiumCents) : "—"}</td>
                <td>{r.installments ? `${r.installments}x ${brl(Math.round(r.premiumCents! / r.installments))}` : "—"}</td>
                <td>{r.attempts}</td>
                <td>{r.latencyMs != null ? `${r.latencyMs} ms` : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
