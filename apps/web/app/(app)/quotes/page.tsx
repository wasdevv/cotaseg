"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import type { QuoteView } from "@cotaseg/contracts";
import { useAuth } from "@/components/auth";
import { Empty, ErrorBox, LinkButton, Loading, Page, Pagination, Select, Status, Table, Td } from "@/components/ui";
import { brl, dateTime } from "@/lib/format";
import { useApi } from "@/lib/use-api";

function QuotesList() {
  const { user } = useAuth();
  const customerId = useSearchParams().get("customerId");
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const { data, error, loading } = useApi<{ items: QuoteView[]; total: number; pageSize: number }>(`/quotes?page=${page}${status ? `&status=${status}` : ""}${customerId ? `&customerId=${customerId}` : ""}`);

  return (
    <Page title="Cotações" actions={user.role === "BROKER" && <LinkButton href="/quotes/new" variant="primary">Nova cotação</LinkButton>}>
      <Select label="Situação" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="max-w-xs">
        <option value="">Todas</option>
        <option value="PROCESSING">Processando</option>
        <option value="COMPLETED">Concluídas</option>
      </Select>
      <ErrorBox message={error} />
      {loading || !data ? (
        <Loading />
      ) : data.items.length === 0 ? (
        <Empty>Nenhuma cotação.</Empty>
      ) : (
        <>
          <Table head={["Cliente", "Veículo", "Melhor preço", "Situação", "Criada em"]}>
            {data.items.map((q) => {
              const prices = q.results.filter((r) => r.premiumCents != null).map((r) => r.premiumCents!);
              return (
                <tr key={q.id}>
                  <Td>
                    <Link href={`/quotes/${q.id}`} className="text-emerald-400 hover:underline">
                      {q.customerName}
                    </Link>
                  </Td>
                  <Td>
                    {q.vehicle.model} {q.vehicle.year}
                  </Td>
                  <Td className="tabular-nums">{prices.length ? brl(Math.min(...prices)) : "—"}</Td>
                  <Td>
                    <Status value={q.status} />
                  </Td>
                  <Td>{dateTime(q.createdAt)}</Td>
                </tr>
              );
            })}
          </Table>
          <Pagination page={page} total={data.total} pageSize={data.pageSize} onPage={setPage} />
        </>
      )}
    </Page>
  );
}

export default function QuotesPage() {
  return (
    <Suspense>
      <QuotesList />
    </Suspense>
  );
}
