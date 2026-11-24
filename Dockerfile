# syntax=docker/dockerfile:1
# Uma imagem para os serviços Bun (api, worker, simulador, migração); o alvo escolhe o comando.

FROM oven/bun:1.4.5 AS deps
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/insurers-sim/package.json apps/insurers-sim/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
COPY packages/database/package.json packages/database/
COPY packages/providers/package.json packages/providers/
COPY packages/billing/package.json packages/billing/
COPY packages/observability/package.json packages/observability/
RUN bun install --frozen-lockfile --ignore-scripts

FROM deps AS source
COPY . .
RUN cd packages/database && bunx prisma generate

# ---- serviços de backend: só dependências de produção, sem o pacote web ----
FROM oven/bun:1.4.5-slim AS backend-deps
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/insurers-sim/package.json apps/insurers-sim/
COPY packages/contracts/package.json packages/contracts/
COPY packages/database/package.json packages/database/
COPY packages/providers/package.json packages/providers/
COPY packages/billing/package.json packages/billing/
COPY packages/observability/package.json packages/observability/
# Sem --frozen-lockfile: o lockfile inclui o workspace web, que esta imagem não leva.
RUN bun install --production --ignore-scripts && rm -rf /root/.bun/install/cache

FROM backend-deps AS runtime
ENV NODE_ENV=production
COPY apps/api apps/api
COPY apps/worker apps/worker
COPY apps/insurers-sim apps/insurers-sim
COPY packages packages
RUN cd packages/database && bunx prisma generate && rm -rf /root/.cache /root/.bun/install/cache && mkdir -p /app/storage && chown bun:bun /app/storage
USER bun

FROM runtime AS api
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s CMD bun -e "fetch('http://localhost:'+(process.env.API_PORT??4000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["bun", "apps/api/src/main.ts"]

FROM runtime AS worker
EXPOSE 9464
CMD ["bun", "apps/worker/src/main.ts"]

FROM runtime AS sim
EXPOSE 4100
CMD ["bun", "apps/insurers-sim/src/main.ts"]

FROM runtime AS migrate
WORKDIR /app/packages/database
CMD ["sh", "-c", "bunx prisma migrate deploy && if [ \"$SEED\" = \"true\" ]; then bun src/seed.ts; fi"]

# ---- front ----
FROM source AS web-build
ARG NEXT_PUBLIC_API_URL=http://localhost:4000
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL NEXT_TELEMETRY_DISABLED=1
RUN cd apps/web && bun run build

FROM oven/bun:1.4.5-slim AS web
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3100 HOSTNAME=0.0.0.0
COPY --from=web-build /app/apps/web/.next/standalone ./
COPY --from=web-build /app/apps/web/.next/static ./apps/web/.next/static
USER bun
EXPOSE 3100
CMD ["bun", "apps/web/server.js"]
