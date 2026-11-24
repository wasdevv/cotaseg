import { Registry } from "@cotaseg/observability";

const requests = new WeakMap<Request, { id: string; start: number }>();
const VALID_ID = /^[\w.-]{1,64}$/;

/** Usa o x-request-id de quem chamou (ALB, front) se for sensato; senão gera um. */
export function startRequest(request: Request) {
  const incoming = request.headers.get("x-request-id");
  const id = incoming && VALID_ID.test(incoming) ? incoming : crypto.randomUUID();
  requests.set(request, { id, start: performance.now() });
  return id;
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
