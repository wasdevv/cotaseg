"use client";

import Link from "next/link";
import { useState } from "react";
import { Empty, ErrorBox, Loading, Page, Pagination, Select, Status, Table, Td } from "@/components/ui";
import { brl, date } from "@/lib/format";
import { useApi } from "@/lib/use-api";

export interface PolicyRow {
  id: string;
  status: string;
  policyNumber: string | null;
  premiumCents: number;
  installments: number;
  startsAt: string | null;
  endsAt: string | null;
  cancelRequestedAt: string | null;
  lastError: string | null;
  provider: { code: string; name: string };
  customer: { id: string; name: string };
}

export default function PoliciesPage() {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const { data, error, loading } = useApi<{ items: PolicyRow[]; total: number; pageSize: number }>(`/policies?page=${page}${status ? `&status=${status}` : ""}`);

  return (
    <Page title="Apólices">
      <Select label="Situação" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="max-w-xs">
        <option value="">Todas</option>
        {["ACTIVE", "PROCESSING", "PENDING", "REJECTED", "CANCELLED"].map((s) => (
          <option key={s} value={s}>
            {{ ACTIVE: "Ativas", PROCESSING: "Em emissão", PENDING: "Pendentes", REJECTED: "Recusadas", CANCELLED: "Canceladas" }[s]}
          </option>
        ))}
      </Select>
      <ErrorBox message={error} />
      {loading || !data ? (
        <Loading />
      ) : data.items.length === 0 ? (
        <Empty>Nenhuma apólice.</Empty>
      ) : (
        <>
          <Table head={["Número", "Segurado", "Seguradora", "Prêmio", "Vigência", "Situação"]}>
            {data.items.map((p) => (
              <tr key={p.id}>
                <Td>
                  <Link href={`/policies/${p.id}`} className="text-emerald-400 hover:underline">
                    {p.policyNumber ?? "em emissão"}
                  </Link>
                </Td>
                <Td>{p.customer.name}</Td>
                <Td>{p.provider.name}</Td>
                <Td className="tabular-nums">
                  {brl(p.premiumCents)} <span className="text-zinc-500">em {p.installments}x</span>
                </Td>
                <Td className="tabular-nums">{p.startsAt ? `${date(p.startsAt)} a ${date(p.endsAt)}` : "—"}</Td>
                <Td>
                  <Status value={p.status} />
                  {p.cancelRequestedAt && p.status === "ACTIVE" && <span className="ml-2 text-xs text-amber-300">cancelando</span>}
                </Td>
              </tr>
            ))}
          </Table>
          <Pagination page={page} total={data.total} pageSize={data.pageSize} onPage={setPage} />
        </>
      )}
    </Page>
  );
}
