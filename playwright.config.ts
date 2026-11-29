import { defineConfig, devices } from "@playwright/test";

/**
 * E2E com a pilha inteira de verdade: simulador, API, worker e Next, num banco próprio
 * (cotaseg_e2e) e com Postgres/RabbitMQ do docker-compose. Portas separadas das de dev.
 */
const DB = "postgresql://cotaseg:cotaseg@localhost:5434/cotaseg_e2e";
const env = {
  DATABASE_URL: DB,
  AMQP_URL: process.env.AMQP_URL ?? "amqp://guest:guest@localhost:5672",
  // Redis próprio do E2E (banco 2): estado de circuito não vaza para dev nem para os testes.
  REDIS_URL: "redis://localhost:6379/2",
  JWT_SECRET: "e2e-secret-with-enough-length",
  GATEWAY_WEBHOOK_SECRET: "e2e-webhook-secret",
  LOG_LEVEL: "warn",
};

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: "http://localhost:3300", trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] }, testIgnore: /mobile/ },
    { name: "mobile", use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } }, testMatch: /mobile\.spec/ },
  ],
  webServer: [
    { command: "bun apps/insurers-sim/src/main.ts", port: 4200, env: { ...env, SIM_PORT: "4200" }, reuseExistingServer: false },
    {
      command: "bun apps/api/src/main.ts",
      url: "http://localhost:4300/health",
      env: { ...env, API_PORT: "4300", CORS_ORIGIN: "http://localhost:3300", WEB_URL: "http://localhost:3300", STORAGE_DIR: "tmp/e2e-storage" },
      reuseExistingServer: false,
    },
    {
      command: "bun apps/worker/src/main.ts",
      port: 9465,
      env: {
        ...env,
        SIM_URL: "http://localhost:4200",
        GATEWAY_URL: "http://localhost:4200",
        GATEWAY_WEBHOOK_URL: "http://localhost:4300/webhooks/gateway",
        RETRY_DELAYS_MS: "200,400,800",
        BILLING_INTERVAL_MS: "300",
        RECONCILE_AFTER_MS: "2000",
        WORKER_METRICS_PORT: "9465",
      },
      reuseExistingServer: false,
    },
    {
      command: "bun run --cwd apps/web dev -- -p 3300",
      url: "http://localhost:3300/login",
      env: { NEXT_PUBLIC_API_URL: "http://localhost:4300" },
      timeout: 120_000,
      reuseExistingServer: false,
    },
  ],
});
