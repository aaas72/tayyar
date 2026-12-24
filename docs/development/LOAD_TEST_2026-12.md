# Pre-launch load test (2026-12-17 / 2026-12-22)

The last task before go-live ([PROJECT_STATUS](../PROJECT_STATUS.md), "Pre-launch work"). Goals: where does the system strain as the number of people working at the same time grows, do the rate limits cause problems when people are behind a single NAT address, and how does the CI queue behave?

## Environment

- **Server:** the rehearsal server from the [installation rehearsal](INSTALL_REHEARSAL_2026-12.md) (Ubuntu 24.04, privileged container). The production compose file and the production resource limits were used: API 2 CPU / 2 GB, PostgreSQL 2 CPU / 2 GB, web 1 CPU, `CI_RUNNER_MAX_JOBS=2`.
- **Limitation:** The server runs in Docker Desktop's virtual machine (10 cores, 8 GB, arm64). Containers of other projects were also using this machine. Absolute times are indicative only; they must be repeated on the real server. Relative results (bottleneck, errors, queue) are valid.
- **Load generator:** [`scripts/load-test.mjs`](../../scripts/load-test.mjs) and [`scripts/load-test-run.sh`](../../scripts/load-test-run.sh). The generator runs inside the server. Each virtual user connects to nginx from its own source IP (`10.99.0.<n>`), so it behaves like separate people on the company network. In `nat` mode everyone comes from a single IP. All traffic goes over HTTPS and through nginx; git also passes through nginx.
- **Data:** 50 users and a shared site repository. The repository is about 2 MB: 80 HTML pages, 30 CSS files, 30 JS files, 15 images and one file per person. Everyone is a Developer in the repository. The repository has a `.tayyar/ci.yml`: every push runs a Node job of about 1 second.

### One virtual user's loop

There is a wait after each action: 3–10 s in "normal" mode, 0.3–1 s in "busy" mode. Action mix:

| Share | Action |
|---|---|
| 60% | Page view: Next.js HTML, `auth/session`, notification count and the page's API calls. Pages: repository home (repository, branches, tree, README, releases), file, commits, pull request list, CI, home page, blame |
| 8% | Code search |
| 15% | The person changes their own file and does a `git push` to their own branch (every push starts a CI run) |
| 10% | Open a pull request, pull request page (details, timeline, files), comment, squash merge, `git fetch` |
| 4% | `git clone` from scratch |
| 3% | Notification list |

## Results (fixed version, `1.0.0-rc3`)

Times are in milliseconds.

| Scenario | Requests/s | Errors | Page API p95 | PR merge p95 | push p95 | clone p95 | API CPU (max) | CI wait avg. / max |
|---|---|---|---|---|---|---|---|---|
| 10 people, normal, 3 min | 5.8 | 0 | 21–100 | 117 | 358 | 272 | 8% | 2.3 / 4.7 s |
| 25 people, normal, 3 min | 14.1 | 0 | 15–82 | 428 | 406 | 275 | 65% | 2.1 / 5.0 s |
| 50 people, normal, 3 min | 26.4 | 0 | 17–100 | 201 | 438 | 523 | 98% | 2.7 / 5.4 s |
| 50 people, **busy** (extremely heavy), 2 min | 95.5 | 0 | 478–1 019 | 3 647 | 3 309 | 2 314 | **206% (limit)** | 15.9 / 23.2 s; 36 jobs queued at the end |
| 10 people, single IP (NAT), 2 min | 5.6 | 0 | 13–39 | 143 | 311 | 286 | — | 2.5 / 5.0 s |
| 25 people, single IP (NAT), 2 min | 12.6 | **5 login 429s** | 11–103 | 200 | 338 | 241 | 99% | 2.5 / 4.9 s |

- Apart from the single "error" in the table, the only non-2xx response is `pr.create 409 pull_request_exists`. This comes from the test scenario itself: the person's branch already has an open pull request.
- PostgreSQL was not strained in any scenario: at most 8% CPU, 12 connections, 100 MB memory. Web (Next.js) at most 9% CPU, 110 MB. nginx 5%.
- API memory at most 363 MB (limit 2 GB).
- All 50 people who use the system being active at the same time is a much higher load than what is realistically expected. According to the product owner, real usage will stay below this.

## Findings

### 1. Every push left a zombie process behind (critical, fixed, [ADR-076](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-076))

- **Symptom:** In the first attempt (`rc2`), when the "busy" scenario started after the normal scenarios, the API could no longer start any `git` process (`git could not be started (EAGAIN)`). Push, clone and pull request merges stopped and did not recover by themselves. 8 of the pushes hung until it was noticed (about 5 days). The cause: the Node process that is the pre-receive hook could not open a thread. The API's health check also went `unhealthy`, because not even `exec` worked in the container.
- **Cause:** 456 zombie `git` processes had piled up in the API container; `pids_limit` is 512. `receive-pack` starts `git maintenance run --auto --detach` after every push. When this process puts itself in the background, it is orphaned and attached to Node, which is process number 1 in the container. Node never reaps this process. The same pile-up existed in staging too: 18 zombies.
- **Fix:** Pushes now run with `receive.autogc=false` (API and git-ssh). Every container uses Docker's init process (`init: true`).
- **Verification:** Before the fix, 3 pushes left 3 new zombies; after it, 0. Throughout the whole series (about 830 pushes), the API's process count stayed at a constant 12. Unit tests are in `git-runner.spec` and git-ssh's `protocol.test`.

### 2. Scheduled git maintenance was never written (open)

[GIT_ENGINE §11](../architecture/GIT_ENGINE_DESIGN.md#11-maintenance-and-backup) specifies a scheduled `git maintenance run --task=gc --task=commit-graph --task=pack-refs` for every repository and a weekly `fsck` sampling. That is why repositories are created with `gc.auto=0`. But no such job exists in the code. Result: repositories are never compacted. Small pushes (under 100 objects) stay as loose objects; over time storage grows and git operations slow down. Not a problem in the short term (weeks). **Recommended as the next task.**

### 3. Login limit behind a single NAT address (information, a decision if needed)

- **General API limit:** "300 requests per minute per IP" (SECURITY §7). This limit is counted separately for each endpoint (`@nestjs/throttler` key: class + endpoint + IP). 25 people from a single IP made about 690 API requests per minute, and no 429 came up.
- **Login limit:** 20 per minute per IP. 25 people logging in from the same IP within 10 seconds gave 5 people a "Too many attempts" (429) response. The person can log in when they try again a little later; since sessions last long, this only happens at moments when everyone logs in at the same time.
- **When it matters:** Only if users reach the server through a single NAT address. VPN and the internal company network usually give each person a separate address. In production, the client addresses in the nginx log should be checked once.

### 4. Capacity and bottleneck

- The bottleneck is the API's CPU. In the "busy" scenario (95 requests/s, far above real usage) it hit the 2 CPU limit and times grew tenfold; still, there were no errors. Most of this load is git processes (push, clone, merge).
- In normal use, 50 people use about 1 CPU of the API. `API_CPUS` can be raised if needed; there is nothing to do on the database side.

### 5. CI queue

- With `CI_RUNNER_MAX_JOBS=2` and 1-second jobs, the average wait up to 50 people is 2–3 s. In the "busy" scenario the queue built up: 16 s on average, 36 jobs queued at the end.
- The jobs in this measurement took 1 s. A real `npm ci && npm run build` takes 1–3 minutes. With 2 concurrent jobs and 2-minute jobs, about 60 jobs run per hour; a queue may form at busy hours. In real use, the CI wait time should be monitored and `CI_RUNNER_MAX_JOBS` raised if needed (each job may take 2 CPU / 4 GB).
- When pushes to the same branch follow each other, the older run is canceled: in the busy scenario most of the 617 jobs were `CANCELLED`. This is the expected behavior and it lightens the queue.

### 6. Background tabs keep polling too (minor, open)

- The CI run page refreshes every 2–3 seconds while a job is running, the pull request checks box and the Pages preview every 5 seconds; so an open CI page means about 50 requests a minute. Refreshing stops when the job finishes.
- But it continues while the tab is in the background (the notification bell does not do this), and if the queue is long, everyone waiting polls. It does not matter for load (per-endpoint limit, PostgreSQL idle). Later it could be stopped in a tab that is not visible, like the bell.

## Out of scope / not measured

- Push and clone over SSH were not measured under load (only HTTPS). The SSH server uses the same git hardening and hooks.
- Real-length CI jobs (npm ci, build) and Pages builds.
- Large repositories (hundreds of MB, long history) and large files.
- Real server hardware (x86_64) and the company network. The scripts are in the repository; the same scenarios can be run again on the real server or in staging (below).

## Running it again

Run only on a test server, in an installation without real data. The script creates 50 users and a repository.

```bash
# on the test server, as root
ip link add lt0 type dummy && ip link set lt0 up
for i in $(seq 1 60); do ip addr add 10.99.0.$i/32 dev lt0; done
mkdir -p /root/load && cp /opt/tayyar/scripts/load-test.mjs /opt/tayyar/scripts/load-test-run.sh /root/load/
# /root/load/admin.json: {"username": "...", "password": "..."} (an ADMIN; delete it when done)
NGINX=$(docker inspect -f '{{(index .NetworkSettings.Networks "tayyar_edge").IPAddress}}' tayyar-nginx-1)
docker run --rm --network host -e NGINX_HOST="$NGINX" -e LOAD_ORIGIN="https://<first address in APP_ORIGINS>" \
  -v /root/load:/load -w /load node:20 node load-test.mjs setup 50
cd /root/load && NGINX_HOST="$NGINX" LOAD_ORIGIN="https://<...>" ./load-test-run.sh 25 180 normal multi n25
# result: /root/load/results/n25.json (timings), mon-n25.txt (resources), ci-n25.txt (CI queue)
```

When done, the test users (`lt01`–`lt50`) must be suspended and `admin.json` and `state.json` deleted.
