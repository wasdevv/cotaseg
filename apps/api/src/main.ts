import { createDb } from "@cotaseg/database";
import { createLogger, initSentry } from "@cotaseg/observability";
import { createApp } from "./app";
import { configFromEnv } from "./config";
import { storageFromEnv } from "./storage";

initSentry("api");
const port = Number(process.env.API_PORT ?? 4000);
const config = configFromEnv();
createApp({
  db: createDb(),
  config,
  storage: storageFromEnv(config.publicApiUrl, config.jwtSecret),
  metricsToken: process.env.METRICS_TOKEN,
}).listen(port);
createLogger("api").info({ port }, "API no ar — Swagger em /docs");
