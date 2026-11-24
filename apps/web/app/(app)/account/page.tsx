"use client";

import { useAuth } from "@/components/auth";
import { Button, Card, ErrorBox, Loading, Page, Table, Td } from "@/components/ui";
import { del } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { useApi } from "@/lib/use-api";

interface SessionRow {
  familyId: string;
  userAgent: string | null;
  ip: string | null;
  createdAt: string;
  current: boolean;
}

const device = (ua: string | null) => {
  if (!ua) return "desconhecido";
  const browser = /Firefox/.test(ua) ? "Firefox" : /Edg\//.test(ua) ? "Edge" : /Chrome/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "navegador";
  const os = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Mac OS/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "";
  return `${browser}${os ? ` no ${os}` : ""}`;
};

export default function AccountPage() {
  const { user } = useAuth();
  const { data, error, reload } = useApi<SessionRow[]>("/auth/sessions");

  return (
    <Page title="Minha conta">
      <Card title="Dados">
        <p className="text-sm">
          {user.name} · {user.email}
        </p>
      </Card>
      <Card title="Sessões abertas">
        <ErrorBox message={error} />
        {!data ? (
          <Loading />
        ) : (
          <Table head={["Dispositivo", "IP", "Entrou em", ""]}>
            {data.map((s) => (
              <tr key={s.familyId}>
                <Td>
                  {device(s.userAgent)} {s.current && <span className="text-xs text-emerald-300">(esta)</span>}
                </Td>
                <Td>{s.ip ?? "—"}</Td>
                <Td className="tabular-nums">{dateTime(s.createdAt)}</Td>
                <Td>
                  {!s.current && (
                    <Button variant="danger" onClick={() => del(`/auth/sessions/${s.familyId}`).then(reload)}>
                      Encerrar
                    </Button>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </Page>
  );
}
