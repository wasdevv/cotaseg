import { createDb } from "@cotaseg/database";
import { createApp } from "./app";
import { configFromEnv } from "./config";
import { storageFromEnv } from "./storage";

const port = Number(process.env.API_PORT ?? 4000);
const config = configFromEnv();
createApp({ db: createDb(), config, storage: storageFromEnv(config.publicApiUrl, config.jwtSecret) }).listen(port);
console.log(`API em http://localhost:${port} — Swagger em /docs`);
