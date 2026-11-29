import type { TraceMeta } from "@cotaseg/database";
import { contextFrom, Registry, SpanKind, SpanStatusCode, tracer, traceparentOf, type Span } from "@cotaseg/observability";

const requests = new WeakMap<Request, { id: string; start: number; span: Span }>();
const VALID_ID = /^[\w.-]{1,64}$/;

/** Usa o x-request-id de quem chamou (ALB, front) se for sensato; senão gera um. */
export function startRequest(request: Request) {
  const incoming = request.headers.get("x-request-id");
  const id = incoming && VALID_ID.test(incoming) ? incoming : crypto.randomUUID();
  // Continua o trace de quem chamou (front, ALB, outro serviço) se vier traceparent.
  const span = tracer().startSpan(
    `${request.method}`,
    { kind: SpanKind.SERVER, attributes: { "http.request.method": request.method, "url.path": new URL(request.url).pathname, "cotaseg.request_id": id } },
    contextFrom(request.headers.get("traceparent")),
  );
  requests.set(request, { id, start: performance.now(), span });
  return id;
}

export function endRequestSpan(request: Request, route: string, status: number, err?: unknown) {
  const info = requests.get(request);
  if (!info || !info.span.isRecording()) return;
  info.span.updateName(`${request.method} ${route}`);
  info.span.setAttributes({ "http.route": route, "http.response.status_code": status });
  if (err) info.span.recordException(err as Error);
  if (status >= 500) info.span.setStatus({ code: SpanStatusCode.ERROR });
  info.span.end();
}

/** O que a requisição passa para os jobs que cria: request id para o log, traceparent para o trace. */
export function traceMeta(request: Request): TraceMeta {
  const info = requests.get(request);
  if (!info) return {};
  return { traceId: info.id, traceparent: traceparentOf(info.span) };
}

export const requestInfo = (request: Request) => requests.get(request);

export function apiMetrics() {
  const registry = new Registry();
  return {
    registry,
    requests: registry.counter("http_requests_total", "Requisições HTTP por rota, método e status"),
    duration: registry.histogram("http_request_duration_seconds", "Duração das requisições HTTP"),
  };
}
