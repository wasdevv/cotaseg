"use client";

import { useState } from "react";
import { RoleGate } from "@/components/auth";
import { Button, ErrorBox, Field, Loading, Page, Table, Td } from "@/components/ui";
import { api } from "@/lib/api";
import { brl, pct } from "@/lib/format";
import { useApi } from "@/lib/use-api";

interface Row {
  month: string;
  quotes: number;
  contracts: number;
  conversionRate: number | null;
  premiumCents: number;
  revenueCents: number;
  cancellations: number;
}

const monthsAgo = (n: number) => {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - n);
  return d.toISOString().slice(0, 7);
};

export default function ReportsPage() {
  const [from, setFrom] = useState(monthsAgo(5));
  const [to, setTo] = useState(monthsAgo(0));
  const qs = `from=${from}&to=${to}`;
  const { data, error, loading } = useApi<Row[]>(`/reports/monthly?${qs}`);
  const [dlError, setDlError] = useState<string | null>(null);

  async function download() {
    try {
      // Download pelo cliente autenticado: um <a href> não levaria o token.
      const blob = await api<Blob>(`/reports/monthly?${qs}&format=csv`);
      const url = URL.createObjectURL(blob);
      const a = Object.assign(document.createElement("a"), { href: url, download: `relatorio-${from}-${to}.csv` });
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setDlError((err as Error).message);
    }
  }

  return (
    <RoleGate roles={["ADMIN", "BROKER"]}>
      <Page title="Relatório mensal" actions={<Button variant="secondary" onClick={download}>Baixar CSV</Button>}>
        <div className="flex flex-wrap gap-3">
          <Field label="De" type="month" value={from} onChange={(e) => setFrom(e.target.value)} />
          <Field label="Até" type="month" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        <ErrorBox message={error ?? dlError} />
        {loading || !data ? (
          <Loading />
        ) : (
          <Table head={["Mês", "Cotações", "Contratos", "Conversão", "Prêmio emitido", "Recebido", "Cancelamentos"]}>
            {data.map((r) => (
              <tr key={r.month}>
                <Td className="tabular-nums">{r.month}</Td>
                <Td className="tabular-nums">{r.quotes}</Td>
                <Td className="tabular-nums">{r.contracts}</Td>
                <Td className="tabular-nums">{pct(r.conversionRate)}</Td>
                <Td className="tabular-nums">{brl(r.premiumCents)}</Td>
                <Td className="tabular-nums">{brl(r.revenueCents)}</Td>
                <Td className="tabular-nums">{r.cancellations}</Td>
              </tr>
            ))}
          </Table>
        )}
      </Page>
    </RoleGate>
  );
}
