"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useState } from "react";
import { useAuth } from "@/components/auth";
import { Button, Card, ErrorBox, Field, Loading, Page, Select, Table, Td } from "@/components/ui";
import { api, del, patch, post } from "@/lib/api";
import { cpfMask, date, dateTime } from "@/lib/format";
import { useApi } from "@/lib/use-api";

interface Customer {
  id: string;
  name: string;
  cpf: string;
  birthDate: string;
  cep: string;
  email: string | null;
  phone: string | null;
  hasAccount: boolean;
  documents: { id: string; kind: string; fileName: string; size: number; createdAt: string }[];
  history: { id: number; action: string; by: string | null; at: string; metadata: Record<string, unknown> }[];
}

const KIND: Record<string, string> = { CNH: "CNH", CRLV: "CRLV", PROOF_OF_ADDRESS: "Comprovante de residência", OTHER: "Outro" };
const ACTION: Record<string, string> = {
  "customer.update": "Cadastro alterado",
  "customer.invite": "Acesso enviado",
  "customer.document_upload": "Documento enviado",
  "customer.document_delete": "Documento removido",
  "customer.delete": "Cliente removido",
};

export default function CustomerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { user } = useAuth();
  const router = useRouter();
  const { data: c, error, reload } = useApi<Customer>(`/customers/${id}`);
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const staff = user.role !== "CUSTOMER";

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

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const str = (k: string) => (String(f.get(k) ?? "").trim() || null);
    await act(() => patch(`/customers/${id}`, { name: str("name"), email: str("email"), phone: str("phone")?.replace(/\D/g, "") ?? null, cep: str("cep") }), "Cadastro salvo.");
  }

  async function upload(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    await act(() => post(`/customers/${id}/documents`, new FormData(form)), "Documento enviado.");
    form.reset();
  }

  async function open(docId: string) {
    const { url } = await api<{ url: string }>(`/customers/${id}/documents/${docId}/url`);
    window.open(url, "_blank", "noopener");
  }

  if (error) return <ErrorBox message={error} />;
  if (!c) return <Loading />;

  return (
    <Page
      title={c.name}
      actions={
        staff && (
          <>
            <Link href={`/quotes?customerId=${c.id}`} className="rounded border border-zinc-700 px-3 py-2 text-sm hover:bg-zinc-800">
              Cotações
            </Link>
            {!c.hasAccount && (
              <Button variant="secondary" onClick={() => act(() => post(`/customers/${id}/invite`), "Convite enviado por e-mail.")}>
                Enviar acesso ao segurado
              </Button>
            )}
            <Button
              variant="danger"
              onClick={() => confirm("Remover o cliente da carteira? Apólices e histórico continuam guardados.") && act(() => del(`/customers/${id}`), "").then(() => router.push("/customers"))}
            >
              Remover
            </Button>
          </>
        )
      }
    >
      <p className="-mt-4 text-sm text-zinc-400">
        CPF {cpfMask(c.cpf)} · nascimento {date(c.birthDate)} · {c.hasAccount ? "tem acesso ao portal" : "sem acesso ao portal"}
      </p>
      <ErrorBox message={msg.err ?? null} />
      {msg.ok && <p className="text-sm text-emerald-400">{msg.ok}</p>}

      <div className="grid gap-4 lg:grid-cols-2">
        {staff && (
          <Card title="Cadastro">
            <form onSubmit={save} className="grid gap-3 sm:grid-cols-2">
              <Field label="Nome" name="name" defaultValue={c.name} className="sm:col-span-2" />
              <Field label="E-mail" name="email" type="email" defaultValue={c.email ?? ""} />
              <Field label="Telefone" name="phone" defaultValue={c.phone ?? ""} placeholder="11999998888" />
              <Field label="CEP" name="cep" defaultValue={c.cep} />
              <div className="flex items-end">
                <Button>Salvar</Button>
              </div>
            </form>
          </Card>
        )}

        <Card title="Documentos">
          {c.documents.length === 0 ? (
            <p className="text-sm text-zinc-500">Nenhum documento.</p>
          ) : (
            <ul className="mb-4 divide-y divide-zinc-800 text-sm">
              {c.documents.map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-2 py-2">
                  <button onClick={() => open(d.id)} className="text-left text-emerald-400 hover:underline">
                    {KIND[d.kind]} — {d.fileName}
                  </button>
                  <span className="flex items-center gap-3 text-xs text-zinc-500">
                    {Math.ceil(d.size / 1024)} KB
                    {staff && (
                      <button onClick={() => act(() => del(`/customers/${id}/documents/${d.id}`), "Documento removido.")} className="text-red-400 hover:underline">
                        remover
                      </button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <form onSubmit={upload} className="flex flex-wrap items-end gap-3">
            <Select label="Tipo" name="kind" defaultValue="CNH">
              {Object.entries(KIND).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
            <label className="text-sm text-zinc-300">
              Arquivo (PDF, JPEG ou PNG, até 10 MB)
              <input type="file" name="file" accept="application/pdf,image/jpeg,image/png" required className="mt-1 block text-sm" />
            </label>
            <Button>Enviar</Button>
          </form>
        </Card>
      </div>

      {staff && (
        <Card title="Histórico">
          <Table head={["Quando", "O quê", "Quem"]}>
            {c.history.map((h) => (
              <tr key={h.id}>
                <Td className="tabular-nums">{dateTime(h.at)}</Td>
                <Td>{ACTION[h.action] ?? h.action}</Td>
                <Td>{h.by ?? "sistema"}</Td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
    </Page>
  );
}
