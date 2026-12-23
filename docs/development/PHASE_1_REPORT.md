# Faz 1 Raporu: Altyapı

> **Tarih:** 2026-12-03 · **Durum:** Tamamlandı, Faz 2 için onay bekliyor
> İlgili: [PHASE_1_IMPLEMENTATION_PLAN](PHASE_1_IMPLEMENTATION_PLAN.md) · [ARCHITECTURE_REVIEW §4–§5](../architecture/ARCHITECTURE_REVIEW.md#4-faz-1-için-kesin-teknik-gereksinimler)

## 1. Özet

Plandaki 14 işin tamamı (P1-01…P1-14) yapıldı ve her biri ayrı bir commit olarak `main`'e gönderildi. Mimari denetimin iki kritik bulgusu bu fazda koddan kalktı:

- **AR-01:** Uygulama artık PostgreSQL'e superuser olarak değil, yalnızca satır okuyup yazabilen `tayyar_app` rolüyle bağlanıyor.
- **AR-02:** Ağ izolasyonu, geliştirme ortamında veritabanı erişimini bozmadan uygulandı.

13 tamamlanma kriterinin hepsi doğrulandı (§2). CI (GitHub Actions) üç job'da yeşil.

## 2. Tamamlanma kriterleri (C1–C13)

| # | Kriter | Sonuç | Kanıt |
|---|---|---|---|
| C1 | Temiz klonda `.env.example` → install, db:up, db:migrate, dev | ✅ | Ayrı dizine taze klon, ayrı compose projesi ve portlar. Migration'lar uygulandı. lint, test, e2e ve build geçti. `pnpm dev` ile Next.js üzerinden `ready` 200, sayfa 200. |
| C2 | `lint && test && test:e2e && build` | ✅ | lint ok, typecheck ok. Testler: checker 4/4, shared 4/4, api 11/11, web 5/5, e2e 12/12. build ok. |
| C3 | `live` her zaman 200, `ready` DB'ye göre 200/503 (API, Next.js, Nginx) | ✅ | e2e: erişilemeyen DB ile `live` 200 / `ready` 503. Next.js üzerinden Postgres durdurulunca `live` 200, `ready` 503, tekrar açılınca 200. Nginx üzerinden `/api/health/*` 200. |
| C4 | API `tayyar_app` ile bağlanır, DDL reddedilir, migration `tayyar_migrator` ile uygulanır | ✅ | `test/db-roles.e2e-spec.ts` (6 test). Negatif kontrol: suite superuser bağlantısıyla çalıştırılınca 4 test başarısız oluyor ve veritabanında hiçbir şey değişmiyor. Yıkıcı denemeler her zaman geri alınan transaction içinde çalışır. |
| C5 | Postgres host'ta yalnızca `127.0.0.1:5440`, override olmadan port yok | ✅ | `lsof`: `127.0.0.1:5440`. Yalnızca `docker-compose.yml` ile portta bağlantı kapalı ve container yalnızca `tayyar_data` ağında. |
| C6 | `full` profilinde web ve nginx'ten `postgres:5432` başarısız, api'den başarılı | ✅ | api: CONNECTED. web: `EAI_AGAIN` (ad bile çözülmüyor). nginx: `bad address 'postgres'`. web'den internete çıkış: `ENETUNREACH`. |
| C7 | Nginx 404'leri ve güvenlik header'ları | ✅ | `/internal/x`, `/internal/`, `/a/b.git`, `/a/b.git/info/refs(?service=…)` → 404. `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, CSP 404 yanıtlarında da var. `X-Powered-By` yok. |
| C8 | Eksik `DATABASE_URL` ile çıkış ≠ 0, mesajda ad var değer yok, `_FILE` çalışır | ✅ | Unit 7 test. Elle denendi: çıkış kodu 1, gizli değer çıktıda yok. `DATABASE_URL_FILE` ile API açıldı ve `ready` 200. |
| C9 | `check-forbidden-apis` ihlal fixture'ında başarısız, kod tabanında başarılı | ✅ | `node:test` 4/4: işaretli 11 ihlalin hepsi doğru satırda yakalanıyor. İzinli fixture temiz, repo temiz. |
| C10 | Container'lar root değil | ✅ | api 10001, web 10001, nginx 101. CI'da imajlar için ayrıca kontrol ediliyor. |
| C11 | CI yeşil, gitleaks temiz | ✅ | Run `47147482475`: test, images ve secrets job'ları success. Not: henüz PR akışı yok; CI hem `main`'e push'ta hem PR'larda çalışır. |
| C12 | Repoda gerçek secret yok | ✅ | gitleaks tüm geçmişte (13 commit) sızıntı bulmadı. `.env` git'te değil. `.env.example` yalnızca `change-me-*` yer tutucuları içeriyor. Web build çıktısında DB parolaları bulunmadı. |
| C13 | Faz 1 raporu | ✅ | Bu doküman |

## 3. Yapılan işler

| İş | Commit | Değişen başlıca dosyalar |
|---|---|---|
| Mimari dokümanlar, ADR-001…034, denetim | `fd1ff6e` | `docs/` |
| P1-01, P1-02: ajan yönergesi, `src/core` yapısı | `cc957b4` | `AGENTS.md`, `CLAUDE.md`, `apps/api/src/core/*`, `apps/api/src/modules/README.md` |
| P1-03: `@tayyar/shared` | `1cfb680` | `packages/shared/*` |
| P1-04: env doğrulama | `0eacaba` | `apps/api/src/core/config/{env,config.module}.ts`, `env.spec.ts`, `main.ts` |
| P1-09: live/ready | `8a0bd0f` | `apps/api/src/core/health/*`, `apps/api/test/app.e2e-spec.ts`, `apps/web/src/app/health-status.tsx` |
| P1-12: localhost bind | `d72d1f7` | `apps/web/package.json` |
| P1-10: web testleri | `d9c839b` | `apps/web/vitest.config.mts`, `health-status.test.tsx` |
| P1-11: yasaklı API kontrolü | `807a6e7` | `scripts/check-forbidden-apis.mjs`, testler ve fixture'lar |
| P1-05: DB rolleri | `44b17e5` | `infrastructure/docker/postgres/init/01-roles.sql`, yeni migration, `prisma.config.ts`, `db-roles.e2e-spec.ts` |
| P1-06: compose ve ağlar | `19e5bfb` | `docker-compose.yml`, `docker-compose.dev.yml` |
| P1-07: Dockerfile'lar | `abbd573` | `infrastructure/docker/{api,web}.Dockerfile`, `prune-optional-peers.mjs`, `.dockerignore`, `next.config.ts` |
| P1-08: Nginx, `full` profili | `f08c0eb` | `infrastructure/nginx/nginx.conf`, compose |
| P1-13: CI | `0100da2`, `2e4c586` | `.github/workflows/ci.yml`, typecheck script'leri |
| P1-14: dokümantasyon | bu commit | `README.md`, `.env.example`, `docs/` |

## 4. Plandan sapmalar (gerekçeli)

Hiçbiri mimari kararı değiştirmiyor, bu yüzden yeni ADR gerekmedi.

1. **Nginx imajı:** Plandaki `nginx:alpine` yerine NGINX Inc.'in resmi `nginxinc/nginx-unprivileged:alpine` imajı (digest ile sabit) kullanıldı. Gerekçe: C10 ("root container yok").
2. **Web test bağımlılıkları:** Plandaki 5 bağımlılık yerine 4 eklendi. `@testing-library/jest-dom` 8 Vitest 5 istiyor; repo genelinde Vitest 4 kullanılıyor. `@vitejs/plugin-react` gerekmedi, çünkü Vite 8 TSX'i kendisi dönüştürüyor.
3. **`prune-optional-peers.mjs`:** pnpm, `@prisma/client`'ın opsiyonel peer'larını (`prisma` CLI, Studio, TypeScript) lockfile'da bağladığı için `pnpm deploy --prod` bunları üretim imajına koyuyordu. Hiçbir pnpm seçeneği bunu engellemedi. Script yalnızca erişilemeyen paketleri siliyor: imaj 718 MB'tan 383 MB'a indi (R14).
4. **Kökte `typescript` devDependency:** AST tabanlı `check-forbidden-apis` için. TypeScript zaten tüm paketlerde var.
5. **Telemetri:** Next.js ve Prisma CLI'ın anonim kullanım verisi imajlarda ve CI'da kapalı (`NEXT_TELEMETRY_DISABLED`, `CHECKPOINT_DISABLE`), ADR-008 ile uyumlu. Geliştirici makinelerinde kapatmak için bkz. §5.
6. **`tayyar_app` zaman aşımları:** DATABASE_DESIGN §3.3'teki `statement_timeout` (30 sn) ve `idle_in_transaction_session_timeout` (60 sn) rol seviyesinde şimdiden uygulandı.
7. **Postgres imajı:** Digest ile sabitlenirken daha yeni bir 18.x build'ine geçildi. Mevcut veri korundu, e2e testleri geçti.

## 5. Bilinen sınırlamalar ve sonraki fazlara kalanlar

| Konu | Durum | Ne zaman |
|---|---|---|
| `X-Forwarded-For` | Nginx gelen değeri üzerine yazıyor (config). API henüz kullanmadığı için uçtan uca test edilmedi. `TRUSTED_PROXIES` ile birlikte test edilecek. | Faz 2 |
| CSP | Nonce gerektirmeyen temel politika var. `script-src` sıkılaştırması auth arayüzüyle gelecek. | Faz 2 |
| `users` tablosu | Eski konvansiyonda (UUIDv4, `timestamp`). Yeniden tasarlanacak. | Faz 2 |
| Container secret'ları | `full` profilinde `DATABASE_URL` env olarak veriliyor (`docker inspect` ile görünür). `_FILE` desteği hazır, Docker secrets'a geçiş yapılacak. | Faz 10 |
| `full` profilinde migration | Host'tan `pnpm db:migrate` ile çalışıyor. Migration container'ı / adımı tanımlanacak. | Faz 10 |
| TLS, HSTS, 80→443 | Yok (Nginx yalnızca `127.0.0.1:8080`) | Faz 10 |
| Geliştirici makinesinde telemetri | Next.js dev sunucusu varsayılan olarak anonim telemetri gönderir. Kapatmak için her geliştirici bir kez `pnpm --filter @tayyar/web exec next telemetry disable` çalıştırabilir. Prisma CLI için `.env`'e `CHECKPOINT_DISABLE=1` eklenebilir. | Karar: ürün sahibi |
| İmaj boyutları | api 383 MB, web 294 MB (çoğu Node base imajı) | İzleniyor |

## 6. Onay bekleyen konular

| # | Konu | Öneri |
|---|---|---|
| Faz 2 | Authentication fazına geçiş | Onay sonrası |
| Q1a | Şirket sahibi `ADMIN` mi `AUDITOR` mı? Ekip projesini kim açabilir? | `AUDITOR`. Proje açma: herkes. |
| Q7 | Git için SSH portu: 22 mi 2222 mi? | 22, Faz 5'ten önce |
| Q8 | RPO / RTO | RPO ≤ 1 saat, RTO ≤ 4 saat |
| ADR | Proposed ADR'ler: 011–016, 018, 020, 021, 023, 024, 030, 031, 033, 034 | Faz 2 öncesi gözden geçirme. Faz 2'yi doğrudan etkileyenler: 011 (session), 023 (argon2), 024 (kullanıcı adı), 030 (session temizliği için scheduler), 031 (parola sıfırlama). |
