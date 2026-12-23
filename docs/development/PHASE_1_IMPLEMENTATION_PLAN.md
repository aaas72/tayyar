# Faz 1: Altyapı Uygulama Planı

> **Durum:** Tamamlandı (2026-12-03). Sonuçlar ve kanıtlar: [PHASE_1_REPORT](PHASE_1_REPORT.md) · **Tarih:** 2026-12-03
> İlgili: [DEVELOPMENT_ROADMAP](DEVELOPMENT_ROADMAP.md) · [SYSTEM_ARCHITECTURE](../architecture/SYSTEM_ARCHITECTURE.md) · [SECURITY_ARCHITECTURE](../architecture/SECURITY_ARCHITECTURE.md)

Faz 1'in amacı, sonraki fazların üzerine inşa edileceği **çalışan, test edilen ve güvenli varsayılanlara sahip** bir monorepo iskeleti kurmaktır. Faz 1 iş kuralı içermez: kullanıcı, auth ve repo özellikleri yoktur.

---

## 1. Ortam analizi (2026-12-03)

| Araç | Sürüm | Durum |
|---|---|---|
| macOS | Darwin 25.6 (arm64) | ✅ |
| Node.js | 24.20.0 | ✅ (`engines: >=24`) |
| pnpm | 12.4.1 | ✅ (`packageManager` ile sabitlendi) |
| Docker / Compose | 29.8.2 / v5.5.1 | ✅ |
| Git | 2.54.0 | ✅ (`merge-tree --write-tree`, `http-backend` mevcut) |
| OpenSSH | 10.3p1 | ✅ (Faz 5 yerel testleri için) |
| gh CLI | 2.100.0 | ✅ (oturum açık) |
| psql | – | Kurulmadı, gerek yok (`docker compose exec postgres psql`) |

**Port çakışmaları:** 5432, 5433 ve 5434 başka projelerin container'larında kullanılıyor. Bu yüzden PostgreSQL `127.0.0.1:5440` üzerinde çalışır. 3000 ve 3001 portları boş.

## 2. Tamamlanan işler (commit `9ea5ee2`)

| # | İş | Kanıt |
|---|---|---|
| ✅ | pnpm workspace (`apps/*`, `packages/*`), kök script'ler (`dev`, `build`, `lint`, `test`, `test:e2e`, `db:*`) | `pnpm -r run build` ve `lint` hatasız |
| ✅ | `apps/web`: Next.js 16.4 (App Router, TS, Tailwind, ESLint) | `next build` başarılı |
| ✅ | `apps/api`: NestJS 12 (ESM, Vitest, oxlint). Dış telemetri paketleri (`@nestjs/observe`, `@nestjs/mau`) kaldırıldı. | `nest build` başarılı |
| ✅ | PostgreSQL 18 (Docker Compose), yalnızca `127.0.0.1:5440`, `pgdata` volume, healthcheck | `docker compose ps` → healthy. `down` + `up` sonrası veri korunuyor (test edildi) |
| ✅ | Prisma 7.10.1 + `@prisma/adapter-pg`, `prisma.config.ts`, ilk migration (`users`) | `prisma migrate dev` başarılı |
| ✅ | `GET /api/health`: DB'ye `SELECT 1` gönderir. Başarılıysa 200, DB kapalıysa 503 döner. | Unit 2/2, e2e 2/2. DB durdurulunca 503 alındı. |
| ✅ | Web ↔ API: Next.js `rewrites` ile `/api/*` → API, ana sayfada durum kartı | `curl :3000/api/health` → 200 |
| ✅ | Kök `.env` (rastgele parola, `chmod 600`, git-ignored), `.env.example`, `.gitignore` | Staged dosyalarda gerçek parola yok (taranarak doğrulandı) |
| ✅ | GitHub private repo, ilk commit | `github.com/ensarsnr/tayyar` (PRIVATE) |
| ✅ | Mimari dokümanlar ve ADR'ler (bu teslim) | `docs/` |

## 3. Fark analizi: Hedef mimari ↔ mevcut durum

> Bu bölüm [mimari denetim](../architecture/ARCHITECTURE_REVIEW.md) (2026-12-03) sonrasında güncellendi. Faz 1'in **kesin** gereksinimleri ve tamamlanma kriterleri o raporun §4–§5 bölümleridir; bu plan onları iş kalemlerine böler.

| Hedef (mimari dokümanlar) | Mevcut | Aksiyon |
|---|---|---|
| Uygulama en az yetkili DB rolüyle bağlanır | **Superuser ile bağlanıyor** (doğrulandı) | P1-05 |
| Postgres yalnızca internal ağda, port yalnızca dev override ile | Varsayılan ağ, port base compose'da | P1-06 |
| `packages/shared` | Yok (`packages/.gitkeep`) | P1-03 |
| `infrastructure/docker`, `infrastructure/nginx` | Yok | P1-07, P1-08 |
| Nginx reverse proxy | Yok (geliştirmede Next.js rewrites) | P1-08 |
| Ortam değişkeni doğrulaması (fail-fast, `*_FILE`) | Yalnızca `DATABASE_URL` kontrolü | P1-04 |
| Liveness / readiness ayrımı | Tek `/api/health` (DB'ye bağlı) | P1-09 |
| API modül yapısı (`src/core`, `src/modules`) | `src/health`, `src/prisma`, `src/config` | P1-02 |
| CI (lint, test, e2e, build, secret taraması) | Yok | P1-13 |
| Web testleri | Yok (yalnızca lint ve build) | P1-10 |
| Shell'siz Git / `$queryRawUnsafe` yasağı için otomatik kontrol | Yok | P1-11 |
| Next.js dev sunucusu yalnızca localhost'ta | `*:3000` dinliyor | P1-12 |
| DB konvansiyonları (UUIDv7, `timestamptz`) | `users` tablosu eski konvansiyonda | Faz 2'de (users tablosu zaten yeniden tasarlanacak) |
| `data_checksums`, `TimeZone=UTC` | Açık / UTC (doğrulandı) | – |

## 4. Kalan işler (onay sonrası)

> 2026-12-03'te onaylandı ve tamamlandı. Her işin commit'i ve plandan sapmalar: [PHASE_1_REPORT §3–§4](PHASE_1_REPORT.md#3-yapılan-işler).

| ID | İş | Ayrıntı | Yeni bağımlılık | Test |
|---|---|---|---|---|
| P1-01 | Kök `AGENTS.md` / `CLAUDE.md` | Yeni geliştirmelerde `docs/`'un okunmasını zorunlu kılan kısa yönerge | – | – |
| P1-02 | API klasör yapısı | `src/health`, `src/prisma`, `src/config` → `src/core/{health,prisma,config}`. `src/modules/` (boş, README ile). Davranış değişmez. | – | Mevcut unit ve e2e testleri yeşil kalmalı |
| P1-03 | `packages/shared` (`@tayyar/shared`) | ESM TS paketi, `tsc` ile `dist`'e derlenir. İlk içerik: health yanıt şemaları ve tipleri, ortak sabitler. API ve web bu tipleri kullanır. | `zod` ([ADR-022](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-022)) | Şema unit testi. Web ve API build'leri paylaşılan tipi kullanır. |
| P1-04 | Env doğrulama | zod şeması: `DATABASE_URL`, `MIGRATION_DATABASE_URL` (yalnızca Prisma CLI), `API_HOST`, `API_PORT`, `NODE_ENV`. Her secret için `X_FILE` desteği (ikisi birden verilirse hata). Hatalı ya da eksik değerde değer **gösterilmeden** açıklayıcı hata verilir ve uygulama başlamaz. | – (zod) | Unit: eksik, hatalı, `_FILE`, ikisi birden senaryoları |
| P1-05 | En az yetkili DB rolleri ([ADR-028](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-028)) | `infrastructure/docker/postgres/init/` script'i: `tayyar_migrator` (şema sahibi, DDL) ve `tayyar_app` (yalnızca DML) oluşturur. `REVOKE CREATE ON SCHEMA public FROM PUBLIC`, `ALTER DEFAULT PRIVILEGES FOR ROLE tayyar_migrator … TO tayyar_app`. `prisma migrate dev` için ayrı shadow DB (`tayyar_shadow`, sahibi migrator; `CREATEDB` verilmez). `prisma.config.ts` → `MIGRATION_DATABASE_URL`, API → `DATABASE_URL` (`tayyar_app`). Parolalar `.env`'den gelir. **Not:** Init script yalnızca boş volume'de çalışır, bu yüzden geliştirme volume'ü bir kez sıfırlanır (`docker compose down -v`; gerçek veri yok). | – | e2e: `current_user = tayyar_app`, `rolsuper = false`. `tayyar_app` ile `CREATE TABLE` ve `DROP TABLE` **reddedilir**. `tayyar_app` ile CRUD çalışır. Migration `tayyar_migrator` ile uygulanır. |
| P1-06 | Compose yapısı ve ağlar ([ADR-029](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-029)) | `docker-compose.yml` (üretime benzer): `edge`, `app` (internal), `data` (internal) ağları; Postgres yalnızca `data`'da, **port yayını yok**. `docker-compose.dev.yml`: Postgres'e `devhost` ağı + `127.0.0.1:5440`. `.env`'de `COMPOSE_FILE=docker-compose.yml:docker-compose.dev.yml` olduğu için `pnpm db:up` değişmeden çalışır. (`gitint` ağı Faz 5'te eklenir.) | – | `docker network inspect`. Dev'de `127.0.0.1:5440` erişilebilir, `0.0.0.0` değil. Override olmadan Postgres'in host portu yok. |
| P1-07 | Dockerfile'lar | `infrastructure/docker/api.Dockerfile`, `web.Dockerfile`: multi-stage, digest ile sabitlenmiş `node:24-alpine`, non-root UID `10001`, `pnpm deploy` ile yalnızca üretim bağımlılıkları, Next.js `output: 'standalone'`, `read_only` root FS ile çalışabilir (tmpfs: `/tmp`, `.next/cache`). api imajı, Faz 4'te Git eklenecek ortak base olarak tasarlanır. | – | `docker build` başarılı. `id -u` ≠ 0. Container'da `/api/health/live` 200. |
| P1-08 | Nginx ve `full` profili | `infrastructure/nginx/nginx.conf`: `/` → web, `/api/` → `api:3001`, `/internal/` → 404, `~ \.git/` → 404 (Faz 5'e kadar), güvenlik header'ları, `client_max_body_size`, access log'da `Authorization` yok, `server_tokens off`. TLS Faz 10'da. Compose `full` profili: nginx + web + api + postgres; nginx dev'de yalnızca `127.0.0.1:8080` yayınlar. | – (image: `nginx:alpine`, digest ile sabit) | `curl 127.0.0.1:8080/api/health/ready` → 200. `/internal/x` ve `/a/b.git/info/refs` → 404. Header'lar mevcut. web ve nginx container'larından `postgres:5432`'ye TCP bağlantısı **başarısız**. |
| P1-09 | Health ayrımı | `GET /api/health/live` (DB'siz, 200), `GET /api/health/ready` (DB, 200/503), `GET /api/health` = ready (geriye uyum). Container healthcheck `live`'ı kullanır. | – | Unit + e2e. DB durdurulunca `live` 200, `ready` 503. |
| P1-10 | Web test altyapısı | Vitest + Testing Library. `HealthStatus` bileşeni için ok, hata ve yükleniyor durumları test edilir. | `vitest`, `@testing-library/react`, `@testing-library/jest-dom`, `jsdom`, `@vitejs/plugin-react` (dev) | `pnpm test` web dahil yeşil |
| P1-11 | Güvenlik kontrolleri (statik) | `scripts/check-forbidden-apis.mjs`: `child_process` içinden `exec`/`execSync`/`execFile` + `shell: true`, `$queryRawUnsafe`, `$executeRawUnsafe` kullanımlarını bulursa hata verir. `pnpm lint`'e bağlanır. | – | Kasıtlı ihlal içeren fixture ile negatif test |
| P1-12 | Next.js dev bind | `next dev --hostname 127.0.0.1 --port 3000` | – | `lsof` ile yalnızca 127.0.0.1 dinlendiği doğrulanır |
| P1-13 | CI (GitHub Actions) | `.github/workflows/ci.yml`: Node 24, pnpm, frozen lockfile → lint (+P1-11) → typecheck → unit → e2e (Postgres service + rol init script) → build → `docker build`. Ayrı job: gitleaks. Action'lar commit SHA ile sabitlenir, `permissions: contents: read`. | – (Actions) | PR üzerinde yeşil çalıştırma |
| P1-14 | Dokümantasyon | README (`full` profili, roller, volume sıfırlama notu), `.env.example` (yeni değişkenler, yer tutucular), dokümanlarda Faz 1 durumunun güncellenmesi | – | – |

**Sıra:** P1-01 → P1-02 → P1-03 → P1-04 → P1-09 → P1-12 → P1-10 → P1-11 → P1-05 → P1-06 → P1-07 → P1-08 → P1-13 → P1-14. Her adımdan sonra tüm test paketi çalıştırılır.

## 5. Kabul kriterleri

Faz 1 tamamlanma kriterleri [ARCHITECTURE_REVIEW §5](../architecture/ARCHITECTURE_REVIEW.md#5-faz-1-tamamlanma-kriterleri) bölümünde **tek kaynak** olarak tutulur. Kriterlerin tamamı sağlanmadan Faz 1 tamamlandı sayılmaz.

## 6. Kapsam dışı (Faz 1)

Kullanıcı ve auth, RBAC, repository ve Git işlemleri, Redis, TLS sertifikaları, üretim kurulumu, monitoring. Bunlar sonraki fazlarda yapılacaktır.

## 7. Onay gereken kararlar

> D1–D5, 2026-12-03'te Faz 1 onayıyla kabul edildi (D2 → [ADR-022](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-022) Accepted). D6 açık.

| # | Karar | Öneri |
|---|---|---|
| D1 | Proje adı ve klasör: mevcut `tayyar` korunsun mu (önerilen yapıdaki `company-git` örnek kabul edilir)? | `tayyar` korunsun |
| D2 | `zod`'un FE ve BE için ortak doğrulama kütüphanesi olması ([ADR-022](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-022)) | Kabul |
| D3 | Dockerfile, Nginx ve `full` profilinin Faz 1'de yapılması (Faz 10'a bırakmak yerine) | Kabul: ağ izolasyonu ve reverse proxy erken doğrulanır |
| D4 | GitHub Actions kullanımı (private repo dakika kotasından düşer) | Kabul |
| D5 | Web testleri için Vitest + Testing Library (5 dev bağımlılığı) | Kabul |
| D6 | Proposed durumdaki ADR'ler (011–016, 018, 020, 021, 023, 024, 030, 031, 033, 034) ve Q1a (şirket sahibi: `ADMIN` mi `AUDITOR` mı; proje oluşturma yetkisi) | Faz 2'ye geçmeden önce gözden geçirilsin |
