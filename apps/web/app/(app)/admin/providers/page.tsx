"use client";

import { useState } from "react";
import { RoleGate } from "@/components/auth";
import { Button, Card, ErrorBox, Loading, Page, Status, Table, Td } from "@/components/ui";
import { patch } from "@/lib/api";
import { useApi } from "@/lib/use-api";

interface Provider {
  id: string;
  code: string;
  name: string;
  active: boolean;
  timeoutMs: number | null;
}

export default function ProvidersPage() {
  const { data, error, reload } = useApi<Provider[]>("/admin/providers");
  const [msg, setMsg] = useState<string | null>(null);

  const update = async (code: string, body: Partial<Provider>) => {
    setMsg(null);
    try {
      await patch(`/admin/providers/${code}`, body);
      await reload();
    } catch (err) {
      setMsg((err as Error).message);
    }
  };

  return (
    <RoleGate roles={["ADMIN"]}>
      <Page title="Seguradoras">
        <ErrorBox message={error ?? msg} />
        <Card>
          {!data ? (
            <Loading />
          ) : (
            <Table head={["Seguradora", "Situação", "Timeout (ms)", ""]}>
              {data.map((p) => (
                <tr key={p.id}>
                  <Td>
                    {p.name} <span className="text-xs text-zinc-500">{p.code}</span>
                  </Td>
                  <Td>{p.active ? <Status value="ACTIVE" /> : <Status value="desativada" />}</Td>
                  <Td>
                    <form
                      className="flex gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const v = String(new FormData(e.currentTarget).get("timeout") ?? "").trim();
                        void update(p.code, { timeoutMs: v ? Number(v) : null });
                      }}
                    >
                      <input name="timeout" type="number" min={200} max={30000} defaultValue={p.timeoutMs ?? ""} placeholder="padrão" className="w-28 rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-sm" />
                      <Button variant="secondary">Salvar</Button>
                    </form>
                  </Td>
                  <Td>
                    <Button variant={p.active ? "danger" : "primary"} onClick={() => update(p.code, { active: !p.active })}>
                      {p.active ? "Desativar" : "Ativar"}
                    </Button>
                  </Td>
                </tr>
              ))}
            </Table>
          )}
          <p className="mt-3 text-xs text-zinc-500">Seguradora desativada deixa de entrar em cotações novas; as já em andamento terminam como indisponíveis.</p>
        </Card>
      </Page>
    </RoleGate>
  );
}
