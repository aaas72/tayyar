# syntax=docker/dockerfile:1
# CI runner image (ADR-060 §4-6). Build from the repo root:
#   docker build -f infrastructure/docker/runner.Dockerfile -t tayyar/runner .
#
# Node only: no git, no docker CLI, no shell use. It talks to the Docker
# Engine API over the mounted socket and to the API's internal listener.

ARG NODE_IMAGE=node:24-alpine@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c

# --- build --------------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
ENV CI=true
RUN corepack enable
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm fetch
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --offline --frozen-lockfile --filter "@tayyar/runner..." \
 && pnpm --filter @tayyar/runner run build \
 && pnpm --filter @tayyar/runner deploy --prod --ignore-scripts /out

# --- runtime ------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
# Runtime hardening as the other images (P10-09): patched packages, no npm,
# corepack or yarn.
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
WORKDIR /app
COPY --from=build /out/package.json ./package.json
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /repo/apps/runner/dist ./dist
# Not root; compose adds the Docker socket's group (DOCKER_SOCKET_GID).
USER 10001:10001
CMD ["node", "dist/main.js"]
