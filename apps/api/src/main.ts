import { createDb } from "@cotaseg/database";
import { createApp } from "./app";
import { configFromEnv } from "./config";

const port = Number(process.env.API_PORT ?? 4000);
createApp({ db: createDb(), config: configFromEnv() }).listen(port);
console.log(`API em http://localhost:${port} — Swagger em /docs`);
