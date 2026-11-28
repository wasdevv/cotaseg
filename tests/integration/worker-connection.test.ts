import { expect, test } from "bun:test";
import { buildProviders } from "@cotaseg/providers";
import { createLogger } from "@cotaseg/observability";
import { connectWithRetry } from "../../apps/worker/src/connect";
import { startWorker } from "../../apps/worker/src/index";
import { AMQP_URL, db, waitFor } from "../helpers";

const silent = createLogger("test", "silent");

test("conexão com o broker tenta de novo e desiste depois do limite", async () => {
  const started = Date.now();
  await expect(connectWithRetry("amqp://guest:guest@localhost:1", silent, 3, 20)).rejects.toThrow();
  expect(Date.now() - started).toBeGreaterThanOrEqual(20 + 40); // esperou entre as tentativas
});

/** Derruba as conexões do worker pela API de gerenciamento do RabbitMQ — como um broker reiniciando. */
async function killConnections() {
  const auth = { authorization: `Basic ${btoa("guest:guest")}` };
  // A API de gerenciamento só lista conexões novas no próximo ciclo de estatísticas (~5 s).
  const conns = await waitFor(async () => {
    const list = (await (await fetch("http://localhost:15672/api/connections", { headers: auth })).json()) as { name: string }[];
    return list.length ? list : null;
  }, 15_000);
  for (const c of conns) await fetch(`http://localhost:15672/api/connections/${encodeURIComponent(c.name)}`, { method: "DELETE", headers: { ...auth, "x-reason": "teste" } });
  return conns.length;
}

const managementUp = await fetch("http://localhost:15672/api/overview", { headers: { authorization: `Basic ${btoa("guest:guest")}` } })
  .then((r) => r.ok)
  .catch(() => false);

test.skipIf(!managementUp)("conexão perdida avisa (o processo sai para o orquestrador reiniciar) em vez de ficar vivo sem consumir", async () => {
  let lost = false;
  const worker = await startWorker({
    db,
    amqpUrl: AMQP_URL,
    providers: buildProviders("http://localhost:1"),
    logLevel: "silent",
    billingIntervalMs: 50,
    onConnectionLost: () => {
      lost = true;
    },
  });
  expect(await killConnections()).toBeGreaterThan(0);
  await waitFor(async () => lost || null, 5_000);
  await worker.stop(); // não pode lançar nem chamar onConnectionLost de novo
  expect(lost).toBe(true);
}, 30_000);
