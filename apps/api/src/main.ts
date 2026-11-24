import { createDb } from "@cotaseg/database";
import { createApp } from "./app";

const port = Number(process.env.API_PORT ?? 4000);
createApp({ db: createDb(), jwtSecret: process.env.JWT_SECRET! }).listen(port);
console.log(`API em http://localhost:${port} — Swagger em /docs`);
