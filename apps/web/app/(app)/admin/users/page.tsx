"use client";

import { useState } from "react";
import { RoleGate, useAuth } from "@/components/auth";
import { Button, Card, ErrorBox, Field, Loading, Page, Select, Status, Table, Td } from "@/components/ui";
import { patch, post } from "@/lib/api";
import { date } from "@/lib/format";
import { useApi } from "@/lib/use-api";

interface User {
  id: string;
  name: string;
  email: string;
  role: "ADMIN" | "BROKER" | "CUSTOMER";
  active: boolean;
  createdAt: string;
}

export default function UsersPage() {
  const { user: me } = useAuth();
  const [role, setRole] = useState("");
  const { data, error, reload } = useApi<{ items: User[] }>(`/admin/users${role ? `?role=${role}` : ""}`);
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg({});
    try {
      await fn();
      setMsg({ ok });
      await reload();
    } catch (err) {
      setMsg({ err: (err as Error).message });
    }
  };

  async function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    await act(() => post("/admin/users", { name: f.get("name"), email: f.get("email"), role: f.get("role") }), "Usuário criado; o convite foi por e-mail.");
    form.reset();
  }

  return (
    <RoleGate roles={["ADMIN"]}>
      <Page title="Usuários">
        <ErrorBox message={error ?? msg.err ?? null} />
        {msg.ok && <p className="text-sm text-emerald-400">{msg.ok}</p>}
        <Card title="Novo usuário">
          <form onSubmit={create} className="grid gap-3 sm:grid-cols-4">
            <Field label="Nome" name="name" required />
            <Field label="E-mail" name="email" type="email" required />
            <Select label="Perfil" name="role" defaultValue="BROKER">
              <option value="BROKER">Corretor</option>
              <option value="ADMIN">Administrador</option>
            </Select>
            <div className="flex items-end">
              <Button>Criar e convidar</Button>
            </div>
          </form>
        </Card>
        <Select label="Mostrar" value={role} onChange={(e) => setRole(e.target.value)} className="max-w-xs">
          <option value="">Equipe</option>
          <option value="CUSTOMER">Segurados</option>
        </Select>
        {!data ? (
          <Loading />
        ) : (
          <Table head={["Nome", "E-mail", "Perfil", "Situação", "Desde", ""]}>
            {data.items.map((u) => (
              <tr key={u.id}>
                <Td>{u.name}</Td>
                <Td>{u.email}</Td>
                <Td>{{ ADMIN: "Administrador", BROKER: "Corretor", CUSTOMER: "Segurado" }[u.role]}</Td>
                <Td>{u.active ? <Status value="ACTIVE" /> : <Status value="desativado" />}</Td>
                <Td className="tabular-nums">{date(u.createdAt)}</Td>
                <Td>
                  {u.id !== me.id && u.role !== "CUSTOMER" && (
                    <Button variant={u.active ? "danger" : "secondary"} onClick={() => act(() => patch(`/admin/users/${u.id}`, { active: !u.active }), u.active ? "Usuário desativado." : "Usuário reativado.")}>
                      {u.active ? "Desativar" : "Reativar"}
                    </Button>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Page>
    </RoleGate>
  );
}
