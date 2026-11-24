export interface Config {
  jwtSecret: string;
  corsOrigin: string;
  /** URL do front, usada nos links dos e-mails. */
  webUrl: string;
  /** URL pela qual o gateway de pagamento alcança a API (webhook). */
  publicApiUrl: string;
  cookieSecure: boolean;
  accessTtl: string;
  refreshTtlDays: number;
  resetTtlMinutes: number;
  gatewayWebhookSecret: string;
}

export function configFromEnv(env = process.env): Config {
  if (!env.JWT_SECRET || env.JWT_SECRET.length < 16) throw new Error("JWT_SECRET ausente ou curto (mínimo 16 caracteres)");
  return {
    jwtSecret: env.JWT_SECRET,
    corsOrigin: env.CORS_ORIGIN ?? "http://localhost:3100",
    webUrl: env.WEB_URL ?? "http://localhost:3100",
    publicApiUrl: env.PUBLIC_API_URL ?? `http://localhost:${env.API_PORT ?? 4000}`,
    cookieSecure: env.COOKIE_SECURE === "true",
    accessTtl: "15m",
    refreshTtlDays: 30,
    resetTtlMinutes: 30,
    gatewayWebhookSecret: env.GATEWAY_WEBHOOK_SECRET ?? "dev-webhook-secret",
  };
}

export const testConfig = (over: Partial<Config> = {}): Config => ({
  jwtSecret: "test-secret-with-enough-length",
  corsOrigin: "http://localhost:3100",
  webUrl: "http://localhost:3100",
  publicApiUrl: "http://localhost:4000",
  cookieSecure: false,
  accessTtl: "15m",
  refreshTtlDays: 30,
  resetTtlMinutes: 30,
  gatewayWebhookSecret: "test-webhook-secret",
  ...over,
});
