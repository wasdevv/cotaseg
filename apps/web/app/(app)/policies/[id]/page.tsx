"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useState } from "react";
import { useAuth } from "@/components/auth";
import { Button, Card, ErrorBox, Loading, Page, Status, Table, Td } from "@/components/ui";
import { post } from "@/lib/api";
import { brl, date, dateTime } from "@/lib/format";
import { useApi } from "@/lib/use-api";
import type { PolicyRow } from "../page";

interface Policy extends PolicyRow {
  protocol: string | null;
  quoteId: string;
  rejectionReason: string | null;
  cancelReason: string | null;
  cancelledAt: string | null;
  payments: { id: string; number: number; amountCents: number; dueDate: string; status: string; paidAt: string | null; failureReason: string | null }[];
  renewals: { id: string; status: string; createdAt: string }[];
  history: { action: string; at: string; metadata: Record<string, unknown> }[];
}

const settled = (p: Policy) => (p.status === "ACTIVE" && !p.cancelRequestedAt) || p.status === "REJECTED" || p.status === "CANCELLED";
const ACTION: Record<string, string> = {
  "policy.request": "Contratação solicitada",
  "policy.issued": "Emitida pela seguradora",
  "policy.rejected": "Recusada pela seguradora",
  "policy.cancel_request": "Cancelamento solicitado",
  "policy.cancelled": "Cancelada na seguradora",
  "policy.retry": "Reprocessamento manual",
  "policy.issue_unconfirmed": "Emissão sem confirmação",
  "policy.cancel_unconfirmed": "Cancelamento sem confirmação",
};

export default function PolicyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { user } = useAuth();
  const router = useRouter();
  const { data: p, error, reload } = useApi<Policy>(`/policies/${id}`, { pollMs: 1500, until: (x) => settled(x) && !x.payments.some((pay) => pay.status === "PROCESSING") });
  const [msg, setMsg] = useState<string | null>(null);

  const act = async (fn: () => Promise<unknown>) => {
    setMsg(null);
    try {
      await fn();
      await reload();
    } catch (err) {
      setMsg((err as Error).message);
    }
  };

  if (error) return <ErrorBox message={error} />;
  if (!p) return <Loading />;
  const daysLeft = p.endsAt ? (new Date(p.endsAt).getTime() - Date.now()) / 86_400_000 : null;

  return (
    <Page
      title={p.policyNumber ? `Apólice ${p.policyNumber}` : "Apólice em emissão"}
      actions={
        <>
          {p.status === "ACTIVE" && !p.cancelRequestedAt && (
            <Button
              variant="danger"
              onClick={() => {
                const reason = prompt("Motivo do cancelamento");
                if (reason) void act(() => post(`/policies/${id}/cancel`, { reason }));
              }}
            >
              Cancelar apólice
            </Button>
          )}
          {user.role === "BROKER" && p.status === "ACTIVE" && daysLeft !== null && daysLeft <= 60 && (
            <Button variant="secondary" onClick={() => act(async () => router.push(`/quotes/${(await post<{ id: string }>(`/policies/${id}/renew`)).id}`))}>
              Renovar
            </Button>
          )}
          {user.role === "ADMIN" && p.lastError && (
            <Button variant="secondary" onClick={() => act(() => post(`/policies/${id}/retry`))}>
              Reprocessar
            </Button>
          )}
        </>
      }
    >
      <ErrorBox message={msg} />
      {p.lastError && (
        <p className="rounded border border-amber-900 bg-amber-950/50 px-3 py-2 text-sm text-amber-200">
          Integração com a seguradora sem confirmação: {p.lastError}
        </p>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Dados">
          <dl className="grid grid-cols-[8rem_1fr] gap-y-2 text-sm">
            <dt className="text-zinc-500">Situação</dt>
            <dd>
              <Status value={p.status} /> {p.cancelRequestedAt && p.status === "ACTIVE" && <span className="text-xs text-amber-300">cancelamento em andamento</span>}
            </dd>
            <dt className="text-zinc-500">Segurado</dt>
            <dd>{p.customer.name}</dd>
            <dt className="text-zinc-500">Seguradora</dt>
            <dd>{p.provider.name}</dd>
            <dt className="text-zinc-500">Protocolo</dt>
            <dd>{p.protocol ?? "—"}</dd>
            <dt className="text-zinc-500">Prêmio</dt>
            <dd className="tabular-nums">
              {brl(p.premiumCents)} em {p.installments}x
            </dd>
            <dt className="text-zinc-500">Vigência</dt>
            <dd className="tabular-nums">{p.startsAt ? `${date(p.startsAt)} a ${date(p.endsAt)}` : "—"}</dd>
            {p.rejectionReason && (
              <>
                <dt className="text-zinc-500">Motivo da recusa</dt>
                <dd>{p.rejectionReason}</dd>
              </>
            )}
            {p.cancelReason && (
              <>
                <dt className="text-zinc-500">Cancelamento</dt>
                <dd>{p.cancelReason}</dd>
              </>
            )}
            <dt className="text-zinc-500">Cotação</dt>
            <dd>
              <Link href={`/quotes/${p.quoteId}`} className="text-emerald-400 hover:underline">
                ver comparação
              </Link>
            </dd>
          </dl>
        </Card>
        <Card title="Histórico">
          <ol className="space-y-1 text-sm">
            {p.history.map((h, i) => (
              <li key={i} className="flex gap-3">
                <span className="w-32 shrink-0 tabular-nums text-zinc-500">{dateTime(h.at)}</span>
                <span>{ACTION[h.action] ?? h.action}</span>
              </li>
            ))}
          </ol>
          {p.renewals.length > 0 && (
            <p className="mt-3 text-sm">
              Renovação:{" "}
              <Link href={`/quotes/${p.renewals[0]!.id}`} className="text-emerald-400 hover:underline">
                cotação de {date(p.renewals[0]!.createdAt)}
              </Link>
            </p>
          )}
        </Card>
      </div>
      <Card title="Parcelas">
        {p.payments.length === 0 ? (
          <p className="text-sm text-zinc-500">As parcelas são geradas quando a seguradora emite a apólice.</p>
        ) : (
          <Table head={["#", "Vencimento", "Valor", "Situação", "Pago em", ""]}>
            {p.payments.map((pay) => (
              <tr key={pay.id}>
                <Td className="tabular-nums">{pay.number}</Td>
                <Td className="tabular-nums">{date(pay.dueDate)}</Td>
                <Td className="tabular-nums">{brl(pay.amountCents)}</Td>
                <Td>
                  <Status value={pay.status} />
                  {pay.failureReason && <p className="mt-1 text-xs text-zinc-500">{pay.failureReason}</p>}
                </Td>
                <Td className="tabular-nums">{dateTime(pay.paidAt)}</Td>
                <Td>
                  {pay.status === "FAILED" && user.role !== "CUSTOMER" && (
                    <Button variant="secondary" onClick={() => act(() => post(`/payments/${pay.id}/retry`))}>
                      Cobrar de novo
                    </Button>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </Page>
  );
}
