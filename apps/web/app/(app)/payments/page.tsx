"use client";

import Link from "next/link";
import { useState } from "react";
import { Empty, ErrorBox, Loading, Page, Pagination, Select, Status, Table, Td } from "@/components/ui";
import { brl, date } from "@/lib/format";
import { useApi } from "@/lib/use-api";

interface Row {
  id: string;
  policyId: string;
  number: number;
  amountCents: number;
  dueDate: string;
  status: string;
  failureReason: string | null;
  policy: { policyNumber: string | null; customer: { name: string } };
}

export default function PaymentsPage() {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const { data, error, loading } = useApi<{ items: Row[]; total: number; pageSize: number }>(`/payments?page=${page}${status ? `&status=${status}` : ""}`);

  return (
    <Page title="Pagamentos">
      <Select label="Situação" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="max-w-xs">
        <option value="">Todas</option>
        <option value="PENDING">A vencer</option>
        <option value="PROCESSING">Em cobrança</option>
        <option value="PAID">Pagas</option>
        <option value="FAILED">Recusadas</option>
        <option value="CANCELLED">Canceladas</option>
      </Select>
      <ErrorBox message={error} />
      {loading || !data ? (
        <Loading />
      ) : data.items.length === 0 ? (
        <Empty>Nenhuma parcela.</Empty>
      ) : (
        <>
          <Table head={["Apólice", "Segurado", "Parcela", "Vencimento", "Valor", "Situação"]}>
            {data.items.map((p) => (
              <tr key={p.id}>
                <Td>
                  <Link href={`/policies/${p.policyId}`} className="text-emerald-400 hover:underline">
                    {p.policy.policyNumber ?? "—"}
                  </Link>
                </Td>
                <Td>{p.policy.customer.name}</Td>
                <Td className="tabular-nums">{p.number}</Td>
                <Td className="tabular-nums">{date(p.dueDate)}</Td>
                <Td className="tabular-nums">{brl(p.amountCents)}</Td>
                <Td>
                  <Status value={p.status} />
                  {p.failureReason && <span className="ml-2 text-xs text-zinc-500">{p.failureReason}</span>}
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
