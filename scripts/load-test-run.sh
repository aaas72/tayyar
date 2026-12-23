#!/bin/bash
# load-test-run.sh <vus> <seconds> <normal|busy> <multi|nat> <label>
# Runs ON the test server (docs/development/LOAD_TEST_2026-12.md): one load run of
# scripts/load-test.mjs (copied to /root/load) plus container CPU/memory/pids,
# database connections every ~5 s, and the CI queue figures of the run.
set -u
mkdir -p /root/load/results
mon="/root/load/results/mon-$5.txt"
t0=$(date -u +%Y-%m-%dT%H:%M:%SZ)
( while true; do
    printf '### %s load=%s\n' "$(date -u +%H:%M:%S)" "$(cut -d' ' -f1-3 /proc/loadavg)"
    docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}} pids={{.PIDs}}' | grep -E 'tayyar|^[0-9a-f]{12} '
    docker exec tayyar-postgres-1 psql -U tayyar -d tayyar -Atc "select 'pg_conn', count(*), count(*) filter (where state='active') from pg_stat_activity where datname='tayyar'; select 'ci', state, count(*) from ci_jobs where created_at >= '$t0' group by state" 2>/dev/null | tr '\n' ' '; echo
    sleep 4
  done ) > "$mon" 2>&1 &
mp=$!
docker run --rm --network host -e NGINX_HOST -e LOAD_ORIGIN -v /root/load:/load -w /load node:20 node /load/load-test.mjs run "$@"
kill $mp
sleep 1
docker exec tayyar-postgres-1 psql -U tayyar -d tayyar -c "select count(*) jobs, count(*) filter (where state in ('SUCCESS','FAILURE')) done, count(*) filter (where state='QUEUED') queued, round(avg(extract(epoch from started_at-created_at))::numeric,1) wait_avg_s, round(max(extract(epoch from started_at-created_at))::numeric,1) wait_max_s, round(avg(extract(epoch from finished_at-started_at))::numeric,1) run_avg_s from ci_jobs where created_at >= '$t0'" > "/root/load/results/ci-$5.txt"
cat "/root/load/results/ci-$5.txt"
