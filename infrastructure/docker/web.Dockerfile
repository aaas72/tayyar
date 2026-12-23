# syntax=docker/dockerfile:1
# Next.js web image (standalone output). Build from the repo root:
#   docker build -f infrastructure/docker/web.Dockerfile -t tayyar/web .

ARG NODE_IMAGE=node:24-alpine@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c

# --- build --------------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
# rewrites() is evaluated at build time. In the full profile Nginx routes /api
# to the API before it reaches Next.js; this value only matters if Next.js
# itself proxies (it must still never be a public address).
ARG API_URL=http://api:3001
ENV CI=true \
    NEXT_TELEMETRY_DISABLED=1 \
    API_URL=${API_URL}
RUN corepack enable
WORKDIR /repo

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm fetch

COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --offline --frozen-lockfile --filter "@tayyar/web..." \
 && pnpm --filter @tayyar/web run build

# --- runtime ------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
# Runtime hardening (P10-09): Alpine packages patched at build time; no npm,
# corepack or yarn (unused at runtime, and their bundled packages only add CVEs).
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
WORKDIR /app

# Root-owned, read-only for the app user. With a read-only root filesystem,
# mount a tmpfs at /app/apps/web/.next/cache (see docker-compose.yml).
COPY --from=build /repo/apps/web/.next/standalone ./
COPY --from=build /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build /repo/apps/web/public ./apps/web/public

USER 10001:10001
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "apps/web/server.js"]
