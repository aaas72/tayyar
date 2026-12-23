# syntax=docker/dockerfile:1
# NestJS API image. Build from the repo root:
#   docker build -f infrastructure/docker/api.Dockerfile -t tayyar/api .
#
# The runtime stage carries the git binary (Phase 4, GIT_ENGINE_DESIGN): api
# and, from Phase 5, git-ssh share this base image, Git version and UID
# (review finding AR-18).

ARG NODE_IMAGE=node:24-alpine@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c

# --- build --------------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
ENV CI=true \
    NEXT_TELEMETRY_DISABLED=1 \
    CHECKPOINT_DISABLE=1
RUN corepack enable
WORKDIR /repo

# Dependencies first, keyed on the lockfile only, for layer caching.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm fetch

COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --offline --frozen-lockfile --filter "@tayyar/api..." \
 && pnpm --filter @tayyar/api run build \
 && pnpm --filter @tayyar/api deploy --prod --ignore-scripts /out \
 && node infrastructure/docker/prune-optional-peers.mjs /out
# --ignore-scripts: the deployed copy must not run `prisma generate` (a dev
# dependency); the generated client is already compiled into dist/.
# prune-optional-peers: drops the prisma CLI, Studio and TypeScript that pnpm
# links in as optional peers of @prisma/client (R14: production deps only).

# --- migrate ------------------------------------------------------------------
# One-shot job (Phase 10, ADR-056 §5): `prisma migrate deploy` as the schema
# owner, then exit. The runtime image below has no Prisma CLI (R14), so the
# API never carries DDL tooling. Build with --target migrate. A fresh base
# like the runtime: no pnpm cache, npm or corepack (P10-09 image scan).
FROM ${NODE_IMAGE} AS migrate
ENV CHECKPOINT_DISABLE=1 \
    PRISMA_HIDE_UPDATE_MESSAGE=1
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
WORKDIR /repo/apps/api
COPY --from=build /repo/node_modules /repo/node_modules
COPY --from=build /repo/apps/api/node_modules ./node_modules
COPY --from=build /repo/apps/api/package.json /repo/apps/api/prisma.config.ts ./
COPY --from=build /repo/apps/api/prisma ./prisma
COPY --from=build /repo/infrastructure/docker/migrate.mjs ./migrate.mjs
USER 10001:10001
CMD ["node", "migrate.mjs"]

# --- runtime ------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    CHECKPOINT_DISABLE=1 \
    API_HOST=0.0.0.0 \
    API_PORT=3001 \
    GIT_BINARY=/usr/bin/git \
    GIT_STORAGE_ROOT=/srv/git
# git only (no git-daemon, no perl extras); the API refuses to start below
# 2.45. /srv/git is the mount point of the git_storage volume: owned by the
# app user so that Docker seeds a new volume with that owner, mode 0700.
# postgresql18-client: pg_dump / pg_restore of the server's major version for
# the backup and restore commands (ADR-050 §8).
# Runtime hardening (P10-09): Alpine packages patched at build time; no npm,
# corepack or yarn (unused at runtime, and their bundled packages only add CVEs).
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* \
 && apk add --no-cache git postgresql18-client \
 && git --version \
 && pg_dump --version | grep -q " 18\." \
 && mkdir -p /srv/git \
 && chown 10001:10001 /srv/git \
 && chmod 0700 /srv/git
WORKDIR /app

# Owned by root and read-only for the app user: the process cannot modify its
# own code, and the container can run with a read-only root filesystem.
COPY --from=build /out/package.json ./package.json
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /repo/apps/api/dist ./dist
# Offline common password list (ADR-051); the API refuses to start without it.
COPY --from=build /repo/apps/api/assets ./assets

USER 10001:10001
EXPOSE 3001
# Liveness only: a database outage must not restart the API (AR-10).
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.API_PORT||3001)+'/api/health/live').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]
