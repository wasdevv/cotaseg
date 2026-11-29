import { beforeEach, expect, test } from "bun:test";
import { client, db, makeApp, quotePayload, resetDb } from "../helpers";

const app = makeApp({}, { metricsToken: "m3tr1cs" });
const { req, token } = client(app);

beforeEach(resetDb);

test("toda resposta leva x-request-id; um id válido de quem chamou é mantido", async () => {
  const generated = await req("GET", "/health");
  expect(generated.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  const kept = await req("GET", "/health", { headers: { "x-request-id": "alb-123" } });
  expect(kept.headers.get("x-request-id")).toBe("alb-123");
  const rejected = await req("GET", "/health", { headers: { "x-request-id": "x".repeat(200) } });
  expect(rejected.headers.get("x-request-id")).not.toBe("x".repeat(200));
});

test("o request id vira o traceId dos jobs que a requisição cria", async () => {
  const t = await token("ana@t.dev");
  const res = await req("POST", "/quotes", { token: t, key: "k", body: quotePayload(), headers: { "x-request-id": "trace-abc" } });
  expect(res.status).toBe(201);
  const events = await db.outboxEvent.findMany();
  expect(events).toHaveLength(3);
  for (const e of events) expect((e.payload as { traceId: string }).traceId).toBe("trace-abc");
});

test("/metrics exige token e usa o padrão da rota, não a URL com id", async () => {
  const t = await token("ana@t.dev");
  await req("GET", `/quotes/${crypto.randomUUID()}`, { token: t });
  await Bun.sleep(20); // a métrica é gravada depois que a resposta sai
  expect((await req("GET", "/metrics")).status).toBe(401);
  const body = await (await req("GET", "/metrics", { headers: { authorization: "Bearer m3tr1cs" } })).text();
  expect(body).toContain('http_requests_total{method="GET",route="/quotes/:id",status="404"} 1');
  expect(body).toContain('route="/auth/login"');
  expect(body).not.toMatch(/route="\/quotes\/[0-9a-f]{8}/);
  expect(body).not.toContain('route="/quotes/"'); // barra final normalizada
});

test("rota inexistente → 404 em JSON", async () => {
  const res = await req("GET", "/nao-existe");
  expect(res.status).toBe(404);
  expect(((await res.json()) as { error: string }).error).toBe("rota não encontrada");
});
