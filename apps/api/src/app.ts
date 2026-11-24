import { cors } from "@elysiajs/cors";
import { swagger } from "@elysiajs/swagger";
import { Elysia } from "elysia";
import { makeDeps, type Deps } from "./context";
import { adminRoutes } from "./routes/admin";
import { authRoutes } from "./routes/auth";
import { customerRoutes } from "./routes/customers";
import { dashboardRoutes } from "./routes/dashboard";
import { paymentRoutes } from "./routes/payments";
import { policyRoutes } from "./routes/policies";
import { quoteRoutes } from "./routes/quotes";

export function createApp(input: Omit<Deps, "jwt">) {
  const d = makeDeps(input);
  return new Elysia()
    .use(cors({ origin: d.config.corsOrigin, credentials: true }))
    .use(swagger({ path: "/docs", documentation: { info: { title: "cotaseg API", version: "0.2.0" } } }))
    .get("/health", () => ({ ok: true }))
    .use(authRoutes(d))
    .use(quoteRoutes(d))
    .use(customerRoutes(d))
    .use(policyRoutes(d))
    .use(paymentRoutes(d))
    .use(adminRoutes(d))
    .use(dashboardRoutes(d));
}
