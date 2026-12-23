#!/usr/bin/env bash
# Runs the browser smoke test (apps/web/scripts/ui-smoke.mjs) against the local
# staging stack over HTTPS, with SSH, Pages and CI. It creates users, projects
# and repositories there: staging only.
#
#   UI_SMOKE_ADMIN_PASSWORD=... scripts/smoke-staging.sh [admin user] [screenshot dir]
#
# The password comes from the environment so that it is neither in this file
# nor in the shell history of whoever copies the command.
set -uo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
admin="${1:-yonetici}"
shots="${2:-}"
: "${UI_SMOKE_ADMIN_PASSWORD:?set UI_SMOKE_ADMIN_PASSWORD to the staging admin password}"
tls="$root/.staging/tls"
[ -f "$tls/server.crt" ] || { echo "no staging certificate in $tls (deploy staging first)" >&2; exit 2; }

# A test browser left behind by an interrupted run would answer on the same port without the certificate pin.
pkill -f 'user-data-dir=.*tayyar-ui-smoke-' 2>/dev/null || true

cd "$root" || exit 2
log="$(mktemp -t tayyar-smoke-staging)"
if [ -n "$shots" ]; then mkdir -p "$shots"; export UI_SMOKE_SHOTS="$shots"; fi
UI_SMOKE_MAILPIT=http://127.0.0.1:8026 \
UI_SMOKE_TLS_CERT="$tls/server.crt" \
UI_SMOKE_CA="$tls/ca.crt" \
UI_SMOKE_SSH_URL=ssh://git@127.0.0.1:2223 \
UI_SMOKE_HOST_RULES='MAP *.pages.staging.test 127.0.0.1' \
UI_SMOKE_CI=1 \
  node apps/web/scripts/ui-smoke.mjs https://127.0.0.1:8443 "$admin" "$UI_SMOKE_ADMIN_PASSWORD" >"$log" 2>&1
code=$?
pkill -f 'user-data-dir=.*tayyar-ui-smoke-' 2>/dev/null || true

echo "passed: $(grep -c '^✓' "$log")   exit: $code   log: $log"
grep '^✗' -A8 "$log" | cut -c1-320 | head -20
exit "$code"
