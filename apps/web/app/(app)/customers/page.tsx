"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { RoleGate } from "@/components/auth";
import { Empty, ErrorBox, Field, Loading, Page, Pagination, Table, Td } from "@/components/ui";
import { cpfMask, date } from "@/lib/format";
import { useApi } from "@/lib/use-api";

interface Row {
  id: string;
  name: string;
  cpf: string;
  email: string | null;
  quotes: number;
  hasAccount: boolean;
  createdAt: string;
}

export default function CustomersPage() {
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [page, setPage] = useState(1);
  useEffect(() => {
    const t = setTimeout(() => {
      setDebounced(q);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);
  const { data, error, loading } = useApi<{ items: Row[]; total: number; pageSize: number }>(`/customers?page=${page}&q=${encodeURIComponent(debounced)}`);

  return (
    <RoleGate roles={["ADMIN", "BROKER"]}>
      <Page title="Clientes">
        <Field label="Buscar por nome ou CPF" value={q} onChange={(e) => setQ(e.target.value)} className="max-w-sm" />
        <ErrorBox message={error} />
        {loading || !data ? (
          <Loading />
        ) : data.items.length === 0 ? (
          <Empty>Nenhum cliente. Clientes entram na carteira ao serem cotados.</Empty>
        ) : (
          <>
            <Table head={["Nome", "CPF", "E-mail", "Cotações", "Acesso", "Desde"]}>
              {data.items.map((c) => (
                <tr key={c.id}>
                  <Td>
                    <Link href={`/customers/${c.id}`} className="text-emerald-400 hover:underline">
                      {c.name}
                    </Link>
                  </Td>
                  <Td className="tabular-nums">{cpfMask(c.cpf)}</Td>
                  <Td>{c.email ?? "—"}</Td>
                  <Td className="tabular-nums">{c.quotes}</Td>
                  <Td>{c.hasAccount ? "sim" : "não"}</Td>
                  <Td>{date(c.createdAt)}</Td>
                </tr>
              ))}
            </Table>
            <Pagination page={page} total={data.total} pageSize={data.pageSize} onPage={setPage} />
          </>
        )}
      </Page>
    </RoleGate>
  );
}
