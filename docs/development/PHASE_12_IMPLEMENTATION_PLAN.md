# Faz 12: Dahili CI Uygulama Planı

> **Durum:** Uygulanıyor · **Tarih:** 2026-12-08 · **Onay:** ürün sahibi ("olur devam edebiliriz … devam edebiliriz geliştirmeye"); önce webhook'lar seçilmişti, şirkette CI aracı olmadığı netleşince dahili CI'a geçildi
> İlgili: [ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060) · [ADR-059](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-059) (ertelendi) · [ADR-043](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-043) (korumalı dallar) · [ADR-048](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-048) (outbox, HKDF) · [ADR-056](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-056) (ağlar, güvenlik duvarı) · [GIT_ENGINE_DESIGN](../architecture/GIT_ENGINE_DESIGN.md)

Faz 12 platforma yerleşik bir CI ekler. Repoya bir `.tayyar/ci.yml` konunca her push'ta ve PR'da lint, test ve build kendiliğinden çalışır. Sonuç PR'da görünür. Korumalı dalda "kontroller geçmeden merge yok" kuralı konabilir.

İşler, platformdan yalıtılmış kullan-at konteynerlerde ayrı bir çalıştırıcıyla (runner) koşar. Amaç, Claude ile site yapan ekiplerin "çalışıyor gibi görünen" değil, derlenen ve test edilen kodu birleştirmesi.

## 1. Kararlar

| # | Karar | Kaynak |
|---|---|---|
| 1 | Kapsam: `.tayyar/ci.yml`, push/PR tetikleyicileri, yeniden çalıştırma ve iptal, canlı log, CI secret'ları, commit durumları, zorunlu kontroller, başarısızlık bildirimi. `needs`, matris, önbellek, artifact, zamanlama, webhook yok | ADR-060 §1 |
| 2 | YAML yapılandırma, sade bir alt küme (`on`, `jobs.<ad>.image/timeout/env/steps[].name/run`); commit'in kendisinden okunur | §2 |
| 3 | Commit başına tek çalıştırma; aynı dala yeni push sıradakileri iptal eder; arşivde CI yok | §3 |
| 4 | Ayrı runner (`apps/runner`): Docker soketi yalnızca onda; API'yle iç ağdan token ile konuşur; Docker Engine API'si, CLI/kabuk yok | §4 |
| 5 | Kaynak `git archive` ile API'den; runner `git` çalıştırmaz | §5 |
| 6 | Kullan-at, yetkisiz, kaynak sınırlı konteyner; ayrı `ci-jobs` ağı (internet var, iç ağlar güvenlik duvarıyla kapalı) | §6 |
| 7 | Yalnızca ADMIN'in izin verdiği imajlar | §7 |
| 8 | Repo CI secret'ları şifreli, logda maskeli | §8 |
| 9 | `ci/<iş>` commit durumları, PR'da kontroller, korumalı dalda zorunlu kontroller | §9–10 |
| 10 | Görmek `repository.read`, yeniden çalıştırma/iptal DEVELOPER, secret'lar MAINTAINER, imajlar ADMIN | §11 |
| 11 | Log veritabanında (≤ 4 MB/iş), çalıştırma 90 gün, log 30 gün | §12 |
| 12 | Arayüz terimi ve yerleşimi görsel maketlerle sorulur. **Seçim (2026-12-08):** menüde "CI"; çalıştırma sayfasında solda işler, sağda seçili işin adımları ve logu (başarısız adım açık gelir). PR'daki kutunun adı "Kontroller"; liste tablo; CI yoksa önerilen yapılandırma | §14 |

## 2. Veri modeli (yeni migration `phase12_ci`)

| Tablo | Kolonlar (özet) | Kısıtlar |
|---|---|---|
| `ci_runs` | `id`, `repository_id`, `number`, `sha`, `branch`, `title` (commit konusu; ek migration `phase12_ci_title`), `event` (`push`/`pull_request`/`rerun`), `pull_request_id`, `triggered_by_id`, `state`, `config_error`, `rerun_of_id`, `created_at`, `started_at`, `finished_at` | `(repository_id, number)` tekil; `sha` 40/64 hex; durum sabit liste; index `(repository_id, created_at desc)`, `(repository_id, sha)` |
| `ci_jobs` | `id`, `run_id`, `name`, `image`, `env` (jsonb), `timeout_minutes`, `state`, `lease_token_hash`, `leased_until`, `runner_name`, `log_bytes`, `log_truncated`, `started_at`, `finished_at`, `error` | `(run_id, name)` tekil; ad `^[A-Za-z0-9_-]{1,64}$`; index `(state, created_at)` |
| `ci_steps` | `job_id`, `index`, `name`, `script`, `state`, `exit_code`, `started_at`, `finished_at` | PK `(job_id, index)`; betik ≤ 16 KB |
| `ci_log_chunks` | `job_id`, `seq`, `step_index`, `content`, `created_at` | PK `(job_id, seq)` |
| `ci_secrets` | `id`, `repository_id`, `name`, `ciphertext`, `key_id`, `created_by_id`, `updated_at`, `created_at` | `(repository_id, name)` tekil; ad biçimi CHECK |
| `ci_allowed_images` | `id`, `pattern`, `note`, `created_by_id`, `created_at` | `pattern` tekil, biçim CHECK |
| `commit_statuses` | `id`, `repository_id`, `sha`, `context`, `state`, `description`, `target_url`, `ci_job_id`, `created_at` | index `(repository_id, sha, context, created_at desc)` |
| `repositories` | + `next_ci_run_number` | – |
| `protected_branches` | + `required_status_checks` (text[], ≤ 20) | – |
| `notifications` | + `ci_run_id` (nullable FK, cascade); tür `ci_failed` | – |

`tayyar_app` yetkileri mevcut tablolardaki gibi. Repo silinince hepsi cascade.

## 3. API (özet)

| Uç | İzin |
|---|---|
| `GET …/ci/runs?branch=&state=&page=`, `GET …/ci/runs/:number` (işler, adımlar) | `repository.read` |
| `GET …/ci/jobs/:id/log?after=` (parçalar, canlı izleme için) | `repository.read` |
| `POST …/ci/runs/:number/rerun`, `POST …/ci/runs/:number/cancel` | `ci.run` |
| `GET …/commits/:sha/statuses` (son durumlar + birleşik) | `repository.read` |
| `GET …/ci/secrets`, `PUT/DELETE …/ci/secrets/:name` (değer asla dönmez; repo başına ≤ 50) | `repository.settings` |
| `GET /api/v1/admin/ci` (runner durumu, kuyruk, imajlar), `POST /api/v1/admin/ci/images`, `DELETE /api/v1/admin/ci/images/:id` | ADMIN (okuma AUDITOR) |
| İç: `POST /internal/ci/claim`, `GET /internal/ci/jobs/:id/source`, `POST …/heartbeat`, `POST …/log`, `POST …/steps/:index`, `POST …/finish` | runner token + iş kira token'ı |

Şemalar `@tayyar/shared`'de (zod). Route kapsama testleri genişletilir.

## 4. İş kalemleri

| ID | İş | Test |
|---|---|---|
| P12-01 | ADR-060, plan, yol haritası; SYSTEM_ARCHITECTURE, SECURITY, DATABASE_DESIGN, GIT_ENGINE_DESIGN | – |
| P12-02 | `ci.yml` şeması ve ayrıştırıcı (`@tayyar/shared`): sınırlar, dal desenleri, satır numaralı hatalar, imaj deseni eşleştirme | Unit: geçerli/geçersiz örnekler, YAML'ın tehlikeli türleri reddedilir, sınırlar |
| P12-03 | Migration ve şema, `tayyar_app` yetkileri, izin `ci.run` | e2e şema: kısıtlar, cascade; unit: rol × izin |
| P12-04 | Tetikleme: ref güncellemesi (push, web merge) ve PR olaylarında çalıştırma oluşturma, tekilleştirme, sıradakileri iptal, yapılandırma hatası kaydı | e2e: push → çalıştırma, eşleşmeyen dal yok, aynı commit tek çalıştırma, yeni push eski sırayı iptal eder, hata satırıyla, arşivde yok, transaction geri alınınca yok |
| P12-05 | İç runner API'si: kiralama (`SKIP LOCKED`), kira token'ı, `git archive` kaynağı, log parçaları (maskeleme, 4 MB sınırı), adım/iş sonuçları, kalp atışı, iptal, kayıp runner zaman aşımı; commit durumlarının yazımı | e2e (sahte runner): iki runner aynı işi alamaz, yanlış token `401`, başka işin kaynağına erişim yok, secret maskeleme, sınır aşımı, zaman aşımıyla `error`, durumlar `pending→success/failure` |
| P12-06 | Kullanıcı API'si: liste, ayrıntı, log, yeniden çalıştır, iptal, durumlar, secret'lar, ADMIN imaj listesi; audit; `mfa-rekey` secret'ları da çevirir | e2e: yetkiler (görmeyen `404`, REPORTER iptal edemez), secret değeri hiçbir yanıtta yok ve veritabanında şifreli, audit metadata'sında değer yok, rekey sonrası çözülür |
| P12-07 | Runner (`apps/runner`): Docker Engine API istemcisi (unix soketi, `http`), imaj çekme, konteyner oluşturma (sınırlar, yetkiler, ağ, kullanıcı), kaynak yükleme, adımları sırayla çalıştırma, log akışı (stdout/stderr ayrıştırma), süre aşımı, iptal, temizlik, açılışta artık temizliği | Unit (sahte Docker API); entegrasyon (gerçek Docker, `TAYYAR_DOCKER_TESTS=1`): başarılı/başarısız adım, süre aşımı, iptal, konteyner kök değil ve yetkisiz, soket/host dizini yok, iç ağa ulaşamaz, temizlik |
| P12-08 | Korumalı dalda zorunlu kontroller; merge kontrolü; PR'da kontroller | e2e: zorunlu bağlam yok/başarısız/bekliyorken `409 merge_blocked` (adlarıyla), `success` sonra merge, head değişince yeniden gerekir |
| P12-09 | Bildirim: başarısız çalıştırma (uygulama içi + e-posta tercihi); saklama süreleri (zamanlayıcı) | e2e: bildirim kime gider, tercih kapalıyken e-posta yok; temizlik |
| P12-10 | Compose: `runner` servisi (dev, staging, prod), `gitint` (iç API) ve yeni `ci-jobs` ağı, `ci_runner_token` secret'ı; INSTALL güvenlik duvarı kuralı ve ayrı VM seçeneği | Staging: iş çalışır; iş konteyneri API/veritabanına ulaşamaz; compose doğrulaması CI'da |
| P12-11 | Arayüz: maketler → ürün sahibi seçimi; CI sekmesi (liste, çalıştırma sayfası, canlı log, ANSI renk), önerilen yapılandırma, PR'da kontroller, commit listesinde simge, korumalı dal formunda zorunlu kontroller, CI secret'ları, yönetimde CI imajları ve runner durumu | Bileşen testleri; erişilebilirlik; CSP |
| P12-12 | Duman testi: örnek web sitesi reposunda push → başarılı çalıştırma; bozuk commit → başarısız, zorunlu kontrolle merge engeli; demo verisi | Tarayıcı duman testi (geliştirme ve staging HTTPS), 0 CSP ihlali |
| P12-13 | Test raporu, PROJECT_STATUS, README (CI kullanım kılavuzu, örnek yapılandırmalar) | – |

## 5. Tamamlanma kriterleri

| # | Kriter |
|---|---|
| L1 | `.tayyar/ci.yml` olan repoda push ve PR çalıştırma başlatır; yapılandırma hatası anlaşılır biçimde (satırıyla) gösterilir |
| L2 | İş, izinli imajda, root olmayan kullanıcıyla, yetkisiz, kaynak sınırlı ve platformun iç ağlarına ulaşamayan bir konteynerde koşar; bittiğinde konteyner silinir |
| L3 | Log canlı izlenir; secret değerleri logda görünmez; sınır aşımı kesilir |
| L4 | Yeniden çalıştırma ve iptal çalışır; runner düşerse iş `error` olur, platform takılmaz |
| L5 | Commit durumları PR'da ve commit listesinde görünür; zorunlu kontroller başarılı olmadan merge edilemez |
| L6 | Secret'lar yalnızca yazılır, şifreli saklanır, MFA anahtar rotasyonundan sağ çıkar; audit'te değer yok |
| L7 | Yetkiler: görmeyen `404`, REPORTER yeniden çalıştıramaz, DEVELOPER secret göremez/yazamaz |
| L8 | Arayüz ürün sahibinin seçtiği maketle uyumlu; bileşen testleri; duman testinde 0 CSP ihlali |
| L9 | Faz 1–11 testleri geçer; CI yeşil; staging runner'la açılır ve örnek iş geçer; yedek/geri yükleme sonrası CI geçmişi durur |

## 6. Riskler

| Risk | Önlem |
|---|---|
| Kullanıcı kodu konteynerden kaçıp host'u ele geçirir | Yetkisiz, root olmayan, `no-new-privileges`, seccomp, soket ve host dizini yok; API'de Docker yok; ayrı VM ve gVisor seçeneği INSTALL'da |
| İş konteyneri iç sistemlere (veritabanı, API) ulaşır | Ayrı `ci-jobs` ağı, platform ağlarına bağlı değil; güvenlik duvarı özel ağları keser; staging'de doğrulanır |
| Secret'lar logla sızar | Maskeleme; yalnızca yazılabilir; README uyarısı (maskeleme kaza önleyicidir) |
| Kötü yapılandırma sunucuyu yorar (sonsuz döngü, büyük log) | Süre sınırı, CPU/bellek/süreç sınırı, eşzamanlılık sınırı, log sınırı |
| Sunucunun internete erişimi yok (imaj, npm) | `CI_HTTP_PROXY`, ayna kayıt defteri; Q9 açık soru |
| Runner veya Docker çöker | Kalp atışı zaman aşımı, açılışta temizlik, yönetimde runner durumu ve alarm |
