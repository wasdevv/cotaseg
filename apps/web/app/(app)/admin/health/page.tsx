"use client";

import Link from "next/link";
import { RoleGate } from "@/components/auth";
import { Card, ErrorBox, Loading, Page, Stat } from "@/components/ui";
import { dateTime } from "@/lib/format";
import { useApi } from "@/lib/use-api";

interface Health {
  outboxBacklog: number;
  outboxOldestAgeSec: number | null;
  unconfirmedPolicies: { id: string; lastError: string; updatedAt: string }[];
  paymentsStuckOverOneHour: number;
  failedEmails: number;
}

export default function HealthPage() {
  const { data, error } = useApi<Health>("/admin/health", { pollMs: 5000 });
  return (
    <RoleGate roles={["ADMIN"]}>
      <Page title="Operação">
        <ErrorBox message={error} />
        {!data ? (
          <Loading />
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Stat label="Outbox pendente" value={data.outboxBacklog} hint={data.outboxOldestAgeSec == null ? "nada parado" : `mais antigo há ${data.outboxOldestAgeSec}s`} />
              <Stat label="Apólices sem confirmação" value={data.unconfirmedPolicies.length} />
              <Stat label="Cobranças paradas > 1h" value={data.paymentsStuckOverOneHour} />
              <Stat label="E-mails com falha" value={data.failedEmails} />
            </div>
            <Card title="Apólices aguardando reprocessamento">
              {data.unconfirmedPolicies.length === 0 ? (
                <p className="text-sm text-zinc-500">Nenhuma.</p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {data.unconfirmedPolicies.map((p) => (
                    <li key={p.id}>
                      <Link href={`/policies/${p.id}`} className="text-emerald-400 hover:underline">
                        {p.id.slice(0, 8)}
                      </Link>{" "}
                      <span className="text-zinc-500">{dateTime(p.updatedAt)}</span> — {p.lastError}
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </>
        )}
      </Page>
    </RoleGate>
  );
}
