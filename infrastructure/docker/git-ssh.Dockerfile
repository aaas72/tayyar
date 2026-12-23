# syntax=docker/dockerfile:1
# git-ssh image (ADR-013, ADR-040 §2). Build from the repo root:
#   docker build -f infrastructure/docker/git-ssh.Dockerfile -t tayyar/git-ssh .
#
# Same base image, Git package and UID as the API (AR-18): both work on the
# same repositories. OpenSSH runs as `git` (10001), never as root.

ARG NODE_IMAGE=node:24-alpine@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c

FROM ${NODE_IMAGE}
ENV NODE_ENV=production \
    GIT_BINARY=/usr/bin/git \
    GIT_STORAGE_ROOT=/srv/git
# The `node` user of the base image holds 1000; `git` gets the API's UID.
# Password field `*`: no password login, but not "locked" (sshd refuses
# locked accounts even for keys).
# Runtime hardening (P10-09): Alpine packages patched at build time; no npm,
# corepack or yarn (unused at runtime, and their bundled packages only add CVEs).
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* \
 && apk add --no-cache git openssh-server openssh-keygen \
 && git --version \
 && addgroup -g 10001 git \
 && adduser -D -H -u 10001 -G git -h /srv/git/home -s /bin/sh git \
 && sed -i 's/^git:!*:/git:*:/' /etc/shadow \
 && mkdir -p /srv/git /etc/tayyar-ssh/host-keys /run/tayyar-ssh \
 && chown 10001:10001 /srv/git /etc/tayyar-ssh/host-keys /run/tayyar-ssh \
 && chmod 0700 /srv/git /etc/tayyar-ssh/host-keys /run/tayyar-ssh

# Code and config owned by root, read-only for `git` (sshd also requires the
# AuthorizedKeysCommand path to be root-owned).
COPY apps/git-ssh/src/config.mjs apps/git-ssh/src/internal-api.mjs apps/git-ssh/src/keys.mjs \
     apps/git-ssh/src/protocol.mjs apps/git-ssh/src/serve.mjs apps/git-ssh/src/write-config.mjs \
     /opt/tayyar-ssh/src/
COPY infrastructure/git-ssh/sshd_config /etc/tayyar-ssh/sshd_config
COPY infrastructure/git-ssh/entrypoint.sh /usr/local/bin/tayyar-ssh-entrypoint
RUN chmod 0755 /opt/tayyar-ssh/src/keys.mjs /opt/tayyar-ssh/src/serve.mjs /usr/local/bin/tayyar-ssh-entrypoint \
 && chmod 0644 /etc/tayyar-ssh/sshd_config \
 && ln -s /opt/tayyar-ssh/src/keys.mjs /usr/local/bin/tayyar-keys \
 && ln -s /opt/tayyar-ssh/src/serve.mjs /usr/local/bin/tayyar-serve

USER 10001:10001
EXPOSE 2222
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "require('node:net').connect(2222,'127.0.0.1').on('data',d=>process.exit(d.toString().startsWith('SSH-2.0-')?0:1)).on('error',()=>process.exit(1))"]
ENTRYPOINT ["/usr/local/bin/tayyar-ssh-entrypoint"]
