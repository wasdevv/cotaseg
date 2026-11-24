"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useRef, useState } from "react";
import type { QuoteView } from "@cotaseg/contracts";
import { useAuth } from "@/components/auth";
import { Button, Card, ErrorBox, Loading, Page, Status, Table, Td } from "@/components/ui";
import { post } from "@/lib/api";
import { brl, dateTime } from "@/lib/format";
import { useApi } from "@/lib/use-api";

const COVERAGE: Record<string, string> = { COLLISION: "Colisão", THEFT: "Roubo e furto", THIRD_PARTY: "Terceiros", GLASS: "Vidros", ROADSIDE: "Assistência 24h" };

export default function QuotePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { user } = useAuth();
  const router = useRouter();
  const quote = useApi<QuoteView>(`/quotes/${id}`, { pollMs: 1000, until: (q) => q.status === "COMPLETED" });
  const events = useApi<{ id: number; type: string; payload: Record<string, unknown>; createdAt: string }[]>(`/quotes/${id}/events`, {
    pollMs: 1500,
    until: () => quote.data?.status === "COMPLETED",
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const keys = useRef<Record<string, string>>({});

  async function contract(providerCode: string) {
    setBusy(providerCode);
    setError(null);
    keys.current[providerCode] ??= crypto.randomUUID();
    try {
      const p = await post<{ id: string }>(`/quotes/${id}/contract`, { providerCode }, { "idempotency-key": keys.current[providerCode]! });
      router.push(`/policies/${p.id}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(null);
    }
  }

  if (quote.error) return <ErrorBox message={quote.error} />;
  if (!quote.data) return <Loading />;
  const q = quote.data;
  const quoted = q.results.filter((r) => r.status === "QUOTED");
  const best = quoted.length ? Math.min(...quoted.map((r) => r.premiumCents!)) : null;
  const canContract = q.status === "COMPLETED" && (user.role === "BROKER" || user.role === "CUSTOMER");

  return (
    <Page title={q.customerName}>
      <p className="-mt-4 text-sm text-zinc-400">
        {q.vehicle.model} {q.vehicle.year} · {q.coverages.map((c) => COVERAGE[c] ?? c).join(", ")} · <Status value={q.status} />
      </p>
      <ErrorBox message={error} />
      <Card title="Respostas das seguradoras">
        <Table head={["Seguradora", "Situação", "Prêmio", "Parcelas", "Tentativas", "Latência", ""]}>
          {q.results.map((r) => (
            <tr key={r.providerCode} className={r.premiumCents === best ? "bg-emerald-950/30" : ""}>
              <Td>
                {r.providerName}
                {r.premiumCents === best && <span className="ml-2 text-xs text-emerald-300">menor preço</span>}
              </Td>
              <Td>
                <Status value={r.status} />
                {r.error && r.status !== "QUOTED" && <p className="mt-1 text-xs text-zinc-500">{r.error}</p>}
              </Td>
              <Td className="tabular-nums">{brl(r.premiumCents)}</Td>
              <Td className="tabular-nums">{r.installments ? `${r.installments}x ${brl(Math.round(r.premiumCents! / r.installments))}` : "—"}</Td>
              <Td className="tabular-nums">{r.attempts}</Td>
              <Td className="tabular-nums">{r.latencyMs != null ? `${r.latencyMs} ms` : "—"}</Td>
              <Td>
                {canContract && r.status === "QUOTED" && (
                  <Button onClick={() => contract(r.providerCode)} disabled={busy !== null}>
                    {busy === r.providerCode ? "Contratando…" : "Contratar"}
                  </Button>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      </Card>
      <Card title="Linha do tempo">
        <ol className="space-y-1 text-sm">
          {(events.data ?? []).map((e) => (
            <li key={e.id} className="flex gap-3">
              <span className="w-32 shrink-0 tabular-nums text-zinc-500">{dateTime(e.createdAt)}</span>
              <span className="text-zinc-300">
                {e.type}
                {typeof e.payload.provider === "string" && <span className="text-zinc-500"> · {e.payload.provider}</span>}
                {typeof e.payload.error === "string" && <span className="text-zinc-500"> · {e.payload.error}</span>}
              </span>
            </li>
          ))}
        </ol>
      </Card>
      <Link href="/quotes" className="text-sm text-zinc-400 hover:text-zinc-200">
        ← Cotações
      </Link>
    </Page>
  );
}
