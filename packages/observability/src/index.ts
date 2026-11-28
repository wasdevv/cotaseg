import * as Sentry from "@sentry/bun";
import pino from "pino";

export * from "./metrics";
export * from "./tracing";

export function createLogger(svc: string, level = process.env.LOG_LEVEL ?? "info") {
  return pino({
    level,
    base: { svc },
    // Nada de token, senha ou documento no log, nem por acidente.
    redact: { paths: ["*.password", "*.token", "*.authorization", "*.cookie", "*.cpf", "req.headers.authorization", "req.headers.cookie"], censor: "[redacted]" },
  });
}

let sentryOn = false;
/** Sentry só liga com SENTRY_DSN; sem ele, captureError é um no-op e nada sai da máquina. */
export function initSentry(svc: string) {
  if (!process.env.SENTRY_DSN || sentryOn) return;
  Sentry.init({ dsn: process.env.SENTRY_DSN, environment: process.env.APP_ENV ?? "development", serverName: svc, tracesSampleRate: 0 });
  sentryOn = true;
}

export function captureError(err: unknown, context: Record<string, unknown> = {}) {
  if (sentryOn) Sentry.captureException(err, { extra: context });
}
