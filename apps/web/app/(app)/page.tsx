"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useAuth } from "@/components/auth";
import { BarChart } from "@/components/bar-chart";
import { Card, ErrorBox, Loading, Page, Stat, Status, Table, Td } from "@/components/ui";
import { brl, pct } from "@/lib/format";
import { useApi } from "@/lib/use-api";

interface Dashboard {
  summary: {
    totalQuotes: number;
    pendingQuotes: number;
    completedQuotes: number;
    conversionRate: number | null;
    activePolicies: number;
    activePremiumCents: number;
    revenueCents: number;
    failedPayments: number;
  };
  providers: {
    code: string;
    name: string;
    active: boolean;
    total: number;
    quoted: number;
    failed: number;
    contracted: number;
    conversionRate: number | null;
    failureRate: number | null;
    avgLatencyMs: number | null;
    p95LatencyMs: number | null;
  }[];
  series: { day: string; quotes: number; policies: number }[];
}

const shortDay = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

export default function DashboardPage() {
  const { user } = useAuth();
  const router = useRouter();
  const isCustomer = user.role === "CUSTOMER";
  useEffect(() => {
    if (isCustomer) router.replace("/policies");
  }, [isCustomer, router]);
  const { data, error, loading } = useApi<Dashboard>(isCustomer ? null : "/dashboard");

  if (isCustomer) return null;
  return (
    <Page title={user.role === "ADMIN" ? "Painel geral" : "Minha carteira"}>
      <ErrorBox message={error} />
      {loading || !data ? (
        <Loading />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Cotações" value={data.summary.totalQuotes} hint={`${data.summary.pendingQuotes} em processamento`} />
            <Stat label="Conversão" value={pct(data.summary.conversionRate)} hint={`de ${data.summary.completedQuotes} concluídas`} />
            <Stat label="Apólices ativas" value={data.summary.activePolicies} hint={`${brl(data.summary.activePremiumCents)} em prêmios`} />
            <Stat label="Recebido" value={brl(data.summary.revenueCents)} hint={`${data.summary.failedPayments} parcelas recusadas`} />
          </div>

          <div className="grid gap-3 lg:grid-cols-2">
            <BarChart title="Cotações por dia (30 dias)" data={data.series.map((s) => ({ label: shortDay(s.day), value: s.quotes }))} />
            <BarChart title="Apólices emitidas por dia (30 dias)" data={data.series.map((s) => ({ label: shortDay(s.day), value: s.policies }))} />
          </div>

          <Card title="Desempenho por seguradora">
            <Table head={["Seguradora", "Consultas", "Cotou", "Falhas", "Contratos", "Conversão", "Latência média", "p95"]}>
              {data.providers.map((p) => (
                <tr key={p.code}>
                  <Td>
                    {p.name} {!p.active && <Status value="desativada" />}
                  </Td>
                  <Td className="tabular-nums">{p.total}</Td>
                  <Td className="tabular-nums">{p.quoted}</Td>
                  <Td className="tabular-nums">
                    {p.failed} <span className="text-zinc-500">({pct(p.failureRate)})</span>
                  </Td>
                  <Td className="tabular-nums">{p.contracted}</Td>
                  <Td className="tabular-nums">{pct(p.conversionRate)}</Td>
                  <Td className="tabular-nums">{p.avgLatencyMs == null ? "—" : `${p.avgLatencyMs} ms`}</Td>
                  <Td className="tabular-nums">{p.p95LatencyMs == null ? "—" : `${p.p95LatencyMs} ms`}</Td>
                </tr>
              ))}
            </Table>
          </Card>
        </>
      )}
    </Page>
  );
}
