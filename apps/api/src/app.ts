import { cors } from "@elysiajs/cors";
import { swagger } from "@elysiajs/swagger";
import { captureError, createLogger } from "@cotaseg/observability";
import { Elysia } from "elysia";
import { makeDeps, type Deps } from "./context";
import { problem } from "./http";
import { adminRoutes } from "./routes/admin";
import { authRoutes } from "./routes/auth";
import { customerRoutes } from "./routes/customers";
import { dashboardRoutes } from "./routes/dashboard";
import { paymentRoutes } from "./routes/payments";
import { policyRoutes } from "./routes/policies";
import { quoteRoutes } from "./routes/quotes";
import { apiMetrics, endRequestSpan, requestInfo, startRequest } from "./telemetry";

export interface AppOptions extends Omit<Deps, "jwt"> {
  /** Token exigido em GET /metrics; sem ele a rota fica aberta (dev). */
  metricsToken?: string;
}

export function createApp({ metricsToken, ...input }: AppOptions) {
  const d = makeDeps(input);
  const log = createLogger("api");
  const m = apiMetrics();

  return new Elysia()
    .onRequest(({ request, set }) => {
      set.headers["x-request-id"] = startRequest(request);
    })
    .onAfterResponse(({ request, set, route, responseValue }) => {
      const info = requestInfo(request);
      if (!info) return;
      const status = responseValue instanceof Response ? responseValue.status : typeof set.status === "number" ? set.status : 200;
      const seconds = (performance.now() - info.start) / 1000;
      // Rota como padrão (/quotes/:id), nunca a URL crua: id na label explode a cardinalidade.
      const labels = { method: request.method, route: route ? route.replace(/(.)\/$/, "$1") : "unmatched", status: String(status) };
      endRequestSpan(request, labels.route, status);
      m.requests.inc(labels);
      m.duration.observe(seconds, { method: request.method, route: labels.route });
      log.info({ requestId: info.id, ...labels, ms: Math.round(seconds * 1000) }, "request");
    })
    .onError(({ code, error, request }) => {
      if (code === "NOT_FOUND") return problem(404, "rota não encontrada");
      if (code === "VALIDATION" || code === "PARSE") return problem(400, "requisição malformada");
      const requestId = requestInfo(request)?.id;
      log.error({ err: error, requestId }, "erro não tratado");
      captureError(error, { requestId, path: new URL(request.url).pathname });
      return problem(500, `erro interno (request id ${requestId})`);
    })
    .use(cors({ origin: d.config.corsOrigin, credentials: true, exposeHeaders: ["x-request-id"] }))
    .use(swagger({ path: "/docs", documentation: { info: { title: "cotaseg API", version: "0.3.0" } } }))
    .get("/health", async () => {
      await d.db.$queryRaw`SELECT 1`;
      return { ok: true };
    })
    .get("/metrics", ({ request }) => {
      if (metricsToken && request.headers.get("authorization") !== `Bearer ${metricsToken}`) return problem(401, "token de métricas inválido");
      return new Response(m.registry.render(), { headers: { "content-type": "text/plain; version=0.0.4" } });
    })
    .use(authRoutes(d))
    .use(quoteRoutes(d))
    .use(customerRoutes(d))
    .use(policyRoutes(d))
    .use(paymentRoutes(d))
    .use(adminRoutes(d))
    .use(dashboardRoutes(d));
}
