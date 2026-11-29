import { z } from "zod";
import { Elysia } from "elysia";
import { guard, type Deps } from "../context";
import { problem } from "../http";

const ProviderPatch = z.object({
  active: z.boolean().optional(),
  timeoutMs: z.number().int().min(200).max(30_000).nullable().optional(),
});

export function adminRoutes(d: Deps) {
  const authed = guard(d);

  return new Elysia({ prefix: "/admin" })
    .get("/providers", async ({ request }) => {
      const user = await authed(request, ["ADMIN"]);
      if (user instanceof Response) return user;
      return d.db.insuranceProvider.findMany({ orderBy: { name: "asc" } });
    })

    .patch("/providers/:code", async ({ request, params, body }) => {
      const user = await authed(request, ["ADMIN"]);
      if (user instanceof Response) return user;
      const parsed = ProviderPatch.safeParse(body);
      if (!parsed.success || Object.keys(parsed.data).length === 0) return problem(422, "informe active e/ou timeoutMs");
      const found = await d.db.insuranceProvider.findUnique({ where: { code: params.code } });
      if (!found) return problem(404, "seguradora não encontrada");
      const updated = await d.db.insuranceProvider.update({ where: { code: params.code }, data: parsed.data });
      const action = parsed.data.active === false ? "provider.disable" : parsed.data.active === true ? "provider.enable" : "provider.update";
      await d.db.auditLog.create({
        data: { userId: user.id, action, resource: "provider", resourceId: found.id, metadata: { before: { active: found.active, timeoutMs: found.timeoutMs }, after: parsed.data } },
      });
      return updated;
    });
}
