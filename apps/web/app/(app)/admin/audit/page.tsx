"use client";

import { useState } from "react";
import { RoleGate } from "@/components/auth";
import { ErrorBox, Field, Loading, Page, Pagination, Select, Table, Td } from "@/components/ui";
import { dateTime } from "@/lib/format";
import { useApi } from "@/lib/use-api";

interface Row {
  id: number;
  action: string;
  resource: string;
  resourceId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  user: { name: string; email: string } | null;
}

export default function AuditPage() {
  const [resource, setResource] = useState("");
  const [action, setAction] = useState("");
  const [page, setPage] = useState(1);
  const qs = new URLSearchParams({ page: String(page), ...(resource ? { resource } : {}), ...(action ? { action } : {}) });
  const { data, error } = useApi<{ items: Row[]; total: number; pageSize: number }>(`/admin/audit?${qs}`);

  return (
    <RoleGate roles={["ADMIN"]}>
      <Page title="Auditoria">
        <div className="flex flex-wrap gap-3">
          <Select label="Recurso" value={resource} onChange={(e) => { setResource(e.target.value); setPage(1); }}>
            <option value="">Todos</option>
            {["user", "customer", "quote", "policy", "payment", "provider", "session"].map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </Select>
          <Field label="Ação começa com" value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }} placeholder="policy." />
        </div>
        <ErrorBox message={error} />
        {!data ? (
          <Loading />
        ) : (
          <>
            <Table head={["Quando", "Quem", "Ação", "Recurso", "Detalhes"]}>
              {data.items.map((r) => (
                <tr key={r.id}>
                  <Td className="whitespace-nowrap tabular-nums">{dateTime(r.createdAt)}</Td>
                  <Td>{r.user?.name ?? "sistema"}</Td>
                  <Td className="font-mono text-xs">{r.action}</Td>
                  <Td className="font-mono text-xs">
                    {r.resource} {r.resourceId?.slice(0, 8)}
                  </Td>
                  <Td className="max-w-md truncate font-mono text-xs text-zinc-400" >{Object.keys(r.metadata).length ? JSON.stringify(r.metadata) : ""}</Td>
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
