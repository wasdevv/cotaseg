import { context, propagation, SpanKind, SpanStatusCode, trace, type Context, type Span } from "@opentelemetry/api";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BasicTracerProvider, BatchSpanProcessor, SimpleSpanProcessor, type SpanExporter } from "@opentelemetry/sdk-trace-base";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";

export { SpanKind, SpanStatusCode, type Context, type Span };

/**
 * Tracing manual (o Bun não roda a auto-instrumentação do Node). O contexto vai explícito de
 * span em span — sem depender de AsyncLocalStorage — e atravessa a fila como `traceparent`
 * no payload do job, no formato W3C. Sem OTEL_EXPORTER_OTLP_ENDPOINT, nada é exportado e os
 * spans são no-op: custo zero em dev e nos testes que não pedem tracing.
 */
let registered = false;

export function initTracing(service: string, exporter?: SpanExporter) {
  if (registered) return;
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!exporter && !endpoint) return;
  const provider = new BasicTracerProvider({
    resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: service, "deployment.environment": process.env.APP_ENV ?? "development" }),
    // Exportador injetado (testes) sai na hora; o de verdade agrupa em lote.
    spanProcessors: [exporter ? new SimpleSpanProcessor(exporter) : new BatchSpanProcessor(new OTLPTraceExporter())],
  });
  trace.setGlobalTracerProvider(provider);
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  registered = true;
  return provider;
}

export const tracer = () => trace.getTracer("cotaseg");

/** Contexto pai a partir de um `traceparent` (cabeçalho HTTP ou campo do job). */
export function contextFrom(traceparent?: string | null): Context {
  if (!traceparent) return context.active();
  return propagation.extract(context.active(), { traceparent });
}

/** `traceparent` de um span, para pôr no payload do job. */
export function traceparentOf(span: Span): string | undefined {
  const carrier: Record<string, string> = {};
  propagation.inject(trace.setSpan(context.active(), span), carrier);
  return carrier.traceparent;
}

export const childContext = (span: Span) => trace.setSpan(context.active(), span);

/** Roda `fn` dentro de um span filho de `parent`, marcando erro e fechando sempre. */
export async function inSpan<T>(
  name: string,
  parent: Context,
  attributes: Record<string, string | number | boolean>,
  fn: (span: Span) => Promise<T>,
  kind: SpanKind = SpanKind.INTERNAL,
): Promise<T> {
  const span = tracer().startSpan(name, { kind, attributes }, parent);
  try {
    return await fn(span);
  } catch (err) {
    span.recordException(err as Error);
    span.setStatus({ code: SpanStatusCode.ERROR, message: (err as Error).message });
    throw err;
  } finally {
    span.end();
  }
}
