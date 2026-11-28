import { RedisClient } from "bun";
import { createDb } from "@cotaseg/database";
import { createLogger, initSentry, initTracing } from "@cotaseg/observability";
import { createApp } from "./app";
import { RedisLoginThrottle } from "./auth";
import { configFromEnv } from "./config";
import { storageFromEnv } from "./storage";

initSentry("api");
initTracing("cotaseg-api");
const port = Number(process.env.API_PORT ?? 4000);
const log = createLogger("api");
const throttle = process.env.REDIS_URL
  ? new RedisLoginThrottle(new RedisClient(process.env.REDIS_URL), 5, 15 * 60_000, (err) => log.error({ err }, "Redis indisponível; limite de login local"))
  : undefined;
const config = configFromEnv();
createApp({
  db: createDb(),
  config,
  storage: storageFromEnv(config.publicApiUrl, config.jwtSecret),
  metricsToken: process.env.METRICS_TOKEN,
  throttle,
}).listen(port);
log.info({ port, sharedThrottle: !!throttle }, "API no ar — Swagger em /docs");
