import { expect, test } from "bun:test";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import { initTracing, SpanKind, SpanStatusCode } from "@cotaseg/observability";
import { waitFor } from "../helpers";
import { completedQuote, createQuote, useStack } from "../stack";

/**
 * Um trace atravessa front → API → outbox → RabbitMQ → worker → seguradora, inclusive nos
 * retries. O exportador em memória recebe os spans do mesmo processo (API via app.handle e
 * worker rodam aqui); em produção cada serviço exporta por OTLP para o coletor.
 */
const exporter = new InMemorySpanExporter();
initTracing("cotaseg-test", exporter);
const { api, sim } = useStack();

const FRONT_TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const FRONT_SPAN = "00f067aa0ba902b7";

test("um trace só, do front até cada seguradora, com os retries dentro dele", async () => {
  exporter.reset();
  await sim.chaos({ provider: "cobalto", down: true });
  const token = await api.token("ana@t.dev");
  const res = await api.req("POST", "/quotes", {
    token,
    key: crypto.randomUUID(),
    body: (await import("../helpers")).quotePayload(),
    headers: { traceparent: `00-${FRONT_TRACE}-${FRONT_SPAN}-01` },
  });
  const { id } = (await res.json()) as { id: string };
  await completedQuote(id);

  const spans = await waitFor(async () => {
    const all = exporter.getFinishedSpans().filter((s) => s.spanContext().traceId === FRONT_TRACE);
    return all.filter((s) => s.name.startsWith("quote ")).length >= 2 + 4 ? all : null; // atlas, boreal + 4 tentativas da cobalto
  });

  const server = spans.find((s) => s.kind === SpanKind.SERVER && s.name === "POST /quotes")!;
  expect(server).toBeDefined();
  expect(server.parentSpanContext?.spanId).toBe(FRONT_SPAN); // continuou o trace do front
  expect(server.attributes["http.response.status_code"]).toBe(201);

  const jobs = spans.filter((s) => s.kind === SpanKind.CONSUMER && s.name === "quote job");
  expect(jobs.length).toBe(2 + 4);
  for (const j of jobs) expect(j.parentSpanContext?.spanId).toBe(server.spanContext().spanId);

  const calls = spans.filter((s) => s.kind === SpanKind.CLIENT);
  const byJob = new Set(jobs.map((j) => j.spanContext().spanId));
  for (const c of calls) expect(byJob.has(c.parentSpanContext!.spanId)).toBe(true);

  const cobalto = calls.filter((c) => c.attributes["cotaseg.provider"] === "cobalto");
  expect(cobalto).toHaveLength(4);
  for (const c of cobalto) expect(c.status.code).toBe(SpanStatusCode.ERROR);
  expect(cobalto.map((c) => c.attributes["cotaseg.attempt"]).sort()).toEqual([1, 2, 3, 4]);
  expect(calls.find((c) => c.attributes["cotaseg.provider"] === "atlas")!.attributes["cotaseg.outcome"]).toBe("quoted");
});

test("sem traceparent de entrada, a API começa um trace novo e o leva para o job", async () => {
  exporter.reset();
  const id = await createQuote(api);
  await completedQuote(id);
  const server = await waitFor(async () => exporter.getFinishedSpans().find((s) => s.name === "POST /quotes") ?? null);
  expect(server.parentSpanContext).toBeUndefined();
  const jobs = await waitFor(async () => {
    const j = exporter.getFinishedSpans().filter((s) => s.name === "quote job");
    return j.length >= 3 ? j : null;
  });
  for (const j of jobs) expect(j.spanContext().traceId).toBe(server.spanContext().traceId);
});
