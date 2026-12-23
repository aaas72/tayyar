# Faz 12 Test Raporu: Dahili CI

> **Tarih:** 2026-12-09 · **Kapsam:** P12-01 – P12-13 ([plan](PHASE_12_IMPLEMENTATION_PLAN.md), [ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060)) · **Durum:** Ürün sahibinin onayını bekliyor

## 1. Özet

Her repoda yerleşik CI var. Repo kökündeki `.tayyar/ci.yml` dosyası işleri tanımlıyor. Her push'ta ve pull request güncellemesinde işler sunucudaki çalıştırıcıda (runner), kullan-at konteynerlerde koşuyor. Sonuç commit'te, commit listesinde ve pull request'te ("Kontroller") görünüyor.

- **Yapılandırma:** İşler, adımlar, imaj, süre, ortam değişkenleri ve dal desenleri. Hatalar Türkçe ve satır numarasıyla gösteriliyor; yanlış yazılmış alan için öneri, YAML'ın metin yerine mantıksal değer/sayı okuduğu yerde "tırnak içine alın" deniyor. Dosya yoksa CI sayfası web sitesi projeleri için hazır bir yapılandırma öneriyor.
- **Yalıtım:**
  - Runner ayrı bir servis; Docker soketi yalnızca onda var. API'de Docker yok.
  - İşler, izin listesindeki imajlarla, uid 1000 kullanıcıyla, yetkisiz (`CapDrop ALL`), `no-new-privileges`, 4 GB / 2 CPU / 1 024 süreç sınırıyla koşuyor.
  - İşler, runner'ın kurduğu `tayyar-ci-jobs` ağında. Bu ağ internete çıkıyor ama platformun ağlarına ve diğer işlere ulaşamıyor (staging'de doğrulandı, §4).
  - Kaynak kod `git archive` ile geliyor; runner `git` çalıştırmıyor.
- **Secret'lar:** Repo başına, yalnızca yazılabilir. Şifreli saklanıyor (MFA anahtarından türetilen anahtar), `mfa-rekey` ile birlikte çevriliyor, loglarda `***` olarak maskeleniyor, audit'te yalnızca adı var.
- **Zorunlu kontroller:** Dal koruma kuralında `ci/<iş>` bağlamları zorunlu tutulabiliyor. Başarılı olmadan merge `409 merge_blocked` (`status_checks`).
- **İşletim:**
  - Log iş başına 4 MB'ta kesiliyor, 30 gün saklanıyor; çalıştırmalar 90 gün saklanıyor.
  - Bir gün içinde alınmayan iş hatayla bitiyor.
  - Sessiz kalan runner'ın işi `error` oluyor.
  - 15 dakikadan uzun süredir iş bekliyor ve hiçbir runner çevrimiçi değilse ADMIN'lere "CI çalıştırıcısı yok" alarmı gidiyor.
  - Başarısız çalıştırmada push'layan kişiye ve PR yazarına bildirim gidiyor (e-posta tercihe göre).
- **Arayüz (ürün sahibinin seçimi):** Menüde "CI". Çalıştırma sayfası A düzeninde: solda işler, sağda seçili işin adımları ve canlı logu; başarısız adım kendiliğinden açık. ANSI renkleri sınıflarla gösteriliyor (HTML ve satır içi stil yok). Ayrıca PR ve commit sayfasında "Kontroller", commit listesinde simge, repo ayarlarında CI secret'ları ve Yönetim → CI (runner durumu, kuyruk, imaj listesi).

Migration'lar: `20261209090000_phase12_ci`, `20261209100000_phase12_ci_title`, `20261209110000_phase12_ci_runner_alert`. Yeni bağımlılık: `yaml` (API; ADR-060 §2). Runner yalnızca Node'un kendi modüllerini kullanıyor.

| Paket | Test | Sonuç |
|---|---|---|
| `scripts` (yasak API denetleyicisi) | 7 | ✅ 7/7 |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `packages/shared` (Faz 12: +68; `ci.yml` şeması, CI ve durum şemaları) | 280 | ✅ 280/280 |
| `apps/api` unit (Faz 12: +40; yapılandırma ayrıştırıcı, log maskeleme, alarm) | 516 | ✅ 516/516 |
| `apps/api` e2e (gerçek PostgreSQL `tayyar_test`, gerçek `git`; Faz 12: +47, 5 yeni dosya) | 651 | ✅ 649/649, 2 atlandı (Docker testleri, aşağıda ayrıca) (55 dosya) |
| `apps/api` e2e, gerçek runner ve Docker (`TAYYAR_DOCKER_TESTS=1`) | 2 | ✅ 2/2 |
| `apps/runner` (yeni; Docker olmadan 36, gerçek Docker ile +4) | 40 | ✅ 40/40 |
| `apps/web` (Faz 12: +17) | 360 | ✅ 360/360 |
| Tarayıcı duman testi (geliştirme, Chrome, host'ta runner) | 34 adım | ✅ 34/34, CSP ihlali 0, beklenmeyen konsol hatası 0 |
| Tarayıcı duman testi (HTTPS staging, compose'daki runner) | 35 adım | ✅ 35/35, CSP ihlali 0, beklenmeyen konsol hatası 0 |
| Staging yedek/geri yükleme (DR tatbikatı) | §5 | ✅ CI tabloları aynı, runner yeni token'la bağlandı, geri yüklenen secret'la iş başarılı; geri yüklemeden çalışır duruma 25 sn |
| Demo verisi (`pnpm db:seed:demo`, boş veritabanı, runner açık) | §6 | ✅ `randevu/sunucu` CI'ı başarılı |

`pnpm lint` (yasak API kontrolü dahil), `pnpm typecheck`, `pnpm db:drift` ("No difference detected") ve `pnpm build` temiz. GitHub CI `694f2bd`'de yeşil: lint/typecheck/test/build, gitleaks, Docker imajları (runner imajı dahil beş imaj; Trivy ve root olmayan kullanıcı kontrolü).

## 2. Tamamlanma kriterleri (L1–L9)

| # | Kriter | Kanıt | Sonuç |
|---|---|---|---|
| L1 | Push ve PR çalıştırma başlatır; yapılandırma hatası satırıyla | `ci-trigger.e2e` (9: yapılandırmasız repo, dal deseni, commit başına tek çalıştırma, yeni commit sıradakini iptal eder, bozuk dosya satırıyla, izinsiz imaj, yalnız `pull_request`, geri alınan işlem); `ci-config.spec` (ayrıştırıcı, sınırlar, öneriler, mantıksal değer ipucu); `ci-api.e2e` "configuration error … with its line" | ✅ |
| L2 | İzinli imaj, uid 1000, yetkisiz, sınırlı, iç ağlara ulaşamaz, konteyner silinir | `docker.int.spec` (gerçek Docker: uid 1000, yetki yok, soket yok, konteyner silinir; root işlemleri reddedilir; süre aşımı; iş ağı köprü adıyla ve işler arası trafik kapalı); `job.spec` (konteyner tanımı: `CapDrop ALL`, `no-new-privileges`, bellek/CPU/süreç sınırı, yalnız CI ağı); staging'de iş konteynerinden API'ye, PostgreSQL'e, `api-internal`'a ve başka bir işe erişim yok, internet var | ✅ |
| L3 | Canlı log, secret görünmez, sınırda kesilir | `ci-runner-api.e2e` "masks secrets … cuts the log at 4 MB"; `ci-log.spec`; `ci-api.e2e` log sayfalama; `ci-docker.e2e` gerçek işte maske; duman testinde logda `token=***`, renkler sınıf olarak | ✅ |
| L4 | Yeniden çalıştırma ve iptal; runner düşerse `error` | `ci-api.e2e` cancel ve re-run (REPORTER için `403`); `ci-runner-api.e2e` kalp atışı (iptal, süre), süpürme (sessiz runner, arşivli repo), bir günü aşan sıra; `job.spec` iptal, süre aşımı, kira kaybı, runner kapanışı; runner yokken `ci_runner` alarmı (`alerts.spec`, `alerts.e2e`) | ✅ |
| L5 | Durumlar PR'da ve commit listesinde; zorunlu kontrol olmadan merge yok | `pull-merge.e2e` "required checks … 409 merge_blocked"; `ci-api.e2e` toplu durum; `ci.test.tsx` (Kontroller kutusu, durum değişince sayfa yenilenir); duman testi: başarısız PR'da merge engelli, düzeltince merge | ✅ |
| L6 | Secret'lar yalnızca yazılır, şifreli, MFA rotasyonundan sağ çıkar, audit'te değer yok | `ci-api.e2e` "secrets: MAINTAINER writes, nobody reads …"; `mfa-rekey.e2e` "moves CI secrets too"; DR tatbikatında geri yüklenen secret'la iş başarılı ve maskeli (§5) | ✅ |
| L7 | Görmeyen `404`, REPORTER yeniden çalıştıramaz, DEVELOPER secret göremez | `ci-api.e2e` "hides everything …" (404), cancel/re-run rol kontrolleri, secrets testinde DEVELOPER `403`; admin imaj listesi: ADMIN yönetir, AUDITOR okur, diğerleri `403` | ✅ |
| L8 | Seçilen maketle uyumlu arayüz, bileşen testleri, 0 CSP ihlali | A düzeni (solda işler, başarısız adım açık), menü "CI", PR'da "Kontroller"; `ci.test.tsx` (10), `ci-admin-view.test.tsx` (2), `lib/ci.test.tsx`; iki duman testinde CSP ihlali 0; ekran görüntüleri açık ve koyu temada kontrol edildi | ✅ |
| L9 | Faz 1–11 testleri geçer; CI yeşil; staging runner'la açılır; DR sonrası CI geçmişi durur | §1 tablo; staging'de runner sağlıklı, duman testindeki işler geçti (§4); DR tatbikatı (§5) | ✅ |

## 3. Duman testi

`apps/web/scripts/ui-smoke.mjs`'e `UI_SMOKE_CI=1` ile açılan CI akışı eklendi (3 adım):

1. Yönetim → CI'da runner "Çevrimiçi". Yeni `ci-site` reposunda CI sayfası önerilen yapılandırmayı gösterir. Repo ayarlarında `SITE_TOKEN` secret'ı eklenir ve değeri bir daha görünmez.
2. `.tayyar/ci.yml` (node:20; Kaynak, Secret, Test adımları) ve renkli çıktı veren bir test push'lanır. Çalıştırma başarılı; logda `token=***`, renkler sınıf olarak (`<span>`, satır içi stil yok); commit listesinde başarılı simgesi.
3. `main` için koruma kuralı `ci/build`'i zorunlu tutar. `bozuk` dalında testi bozan commit, ondan PR. PR'da "Kontroller" başarısız ve merge engelli; çalıştırma sayfası başarısız adımı açık getirir (çıkış kodu 1, kırmızı satır); başarısızlık bildirimi gelir. Düzelten push'tan sonra kontroller geçer ve PR merge edilir.

| Ortam | Sonuç |
|---|---|
| Geliştirme (`next start` + API, host'ta runner, Docker Desktop) | 34/34 adım, CSP ihlali 0, beklenmeyen konsol hatası 0 |
| Staging (HTTPS, compose'daki `runner` servisi) | 35/35 adım (Git HTTPS ve SSH dahil), CSP ihlali 0, beklenmeyen konsol hatası 0 |

Not (2026-12-11): Geliştirme koşusunda API ve runner `dist`'ten çalışıyor; gate bu çıktıyı yenilemiyor ve koşu 2026-12-09 16:51 tarihli API derlemesiyle yapıldı. O derlemede CI kodunun tamamı vardı, sonradan eklenen tek API değişikliği (runner alarmı) duman testinde denenmiyor. Staging koşusu güncel koddan derlenen imajlarla yapıldı. Duman betiği artık API ve runner'ı da derliyor; MFA kapatıldıktan sonra taze derlemeyle tekrarlanan geliştirme koşusu 33/33 geçti (MFA adımı tek adıma indi), CSP ihlali 0.

İlk koşu bir arayüz hatası buldu: başarısız kontrol PR'da görünürken merge kutusu "bekliyor" demeye devam ediyordu (§7).

## 4. Staging

- Staging imajları yeni koddan yeniden derlendi (runner imajı dahil). `migrate` işi `20261209110000_phase12_ci_runner_alert`'i uyguladı; yığın sağlıklı açıldı, runner yeniden başlamadan çalışıyor ve `tayyar-ci-jobs` ağını kendisi kurdu.
- Yalıtım (P12-10'da, staging'de bir iş konteynerinden): API, PostgreSQL ve `api-internal` adreslerine bağlantı kurulamadı; aynı ağdaki başka bir işe erişilemedi; internet erişimi var.
- Duman testi §3'teki sonuçla geçti.

## 5. Yedek ve geri yükleme (L9)

Faz 10 prosedürü (INSTALL §9) CI kontrolleriyle tekrarlandı (`node scripts/deploy.mjs staging`; yalnızca yerel staging):

1. CI tablolarının satır sayısı ve içerik özeti alındı (`ci_runs`, `ci_jobs`, `ci_steps`, `ci_log_chunks`, `ci_secrets`, `ci_allowed_images`, `commit_statuses`, repo başına çalıştırma sayacı).
2. Yedek alındı. Yığın, volume'lar ve MFA/yedek anahtarı dışındaki tüm secret'lar silindi.
3. Yeni kurulum: secret'lar yeniden üretildi (`ci_runner_token` dahil), iki anahtar aynı kaldı. Geri yükleme, yığını başlatma.

| Kontrol | Sonuç |
|---|---|
| Geri yükleme | Veritabanı ve 7 bundle doğrulandı; 12 repo, fsck hatası 0, uzlaştırma temiz |
| Giriş + TOTP, sayılar, audit zinciri, HTTPS clone | ✅ (239 kayıt, çapa bulgusu 0) |
| CI tabloları | 8 özetin hepsi aynı (4 çalıştırma, 1 secret) |
| Runner | Yeni `ci_runner_token`'la yeniden başlamadan bağlandı (yeniden başlatmadan sonra görüldü) |
| Geri yüklenen secret | Çalıştırma #1 yeniden çalıştırıldı → #5 başarılı; logda `token=***`, değer yok |
| Süre | Geri yüklemeden çalışır duruma 25 sn; tatbikat toplam 66 sn |

İlk denemede TOTP kontrolü `401` verdi. Neden ürün değil test düzeneğiydi: staging duman testi yöneticinin MFA'sını sıfırlayıp yeniden kaydediyor, tatbikat ise eski TOTP anahtarını kullanıyordu. MFA yeniden kaydedildi, tatbikat baştan koşuldu ve tamamı geçti.

## 6. Demo verisi

`scripts/seed-demo.mjs` `randevu/sunucu` reposuna `.tayyar/ci.yml` ekliyor: `node:22-alpine`, `node --experimental-strip-types src/takvim.test.ts` (ek bağımlılık yok). Boş bir veritabanında, runner açıkken:

- Seed tamamlandı (kullanıcılar, projeler, issue'lar, PR'lar, sürümler).
- `randevu/sunucu` #1 (push, `main`) başarılı. Log: imaj, kaynak kod hazır, komut, yeşil "✓ takvim testleri geçti".

## 7. Bulunan ve düzeltilen

| # | Bulgu | Nerede bulundu | Düzeltme |
|---|---|---|---|
| 1 | Compose, hiçbir servisin kullanmadığı ağı kurmuyor; runner `network.missing` ile sürekli yeniden başlıyordu | Staging | Runner iş ağını kendisi kuruyor (`tayyar-ci` köprüsü, işler arası trafik kapalı, `tayyar.ci=1` etiketi); INSTALL §3 güvenlik duvarı kuralı bu köprü adına göre |
| 2 | `run: true` YAML'da mantıksal değer olarak okunuyor; hata mesajı nedenini söylemiyordu | Docker e2e | Mesaj "Tırnak içine alın" diyor (mantıksal değer ve sayı için) |
| 3 | PR'da kontrol başarısız görünürken merge kutusu "Kontrol ci/build: bekliyor" diyordu | Duman testi | "Kontroller" kutusu durum değişince PR'ı yeniliyor; bileşen testi eklendi |
| 4 | Çalıştırma sayfasında adımın komutu iki kez görünüyordu (tanım ve log) | Ekran görüntüsü | Komut, log gelene kadar tanımdan; sonra yalnızca logdan |
| 5 | Docker e2e izin listesine eklediği `alpine:3*`'ü bırakıyor, sonraki e2e koşusunda iki test başarısız oluyordu | Tam e2e | Test kaydı sonunda siliyor |
| 6 | gitleaks, Docker e2e'deki uydurma secret değerini (`generic-api-key`) yakaladı; `8c93eda` ve `5ce5183`'te CI kırmızıydı | GitHub CI | Değer çalışma anında üretiliyor; eski commit'teki bulgu gerekçesiyle `.gitleaksignore`'da |

## 8. Bilinen sınırlar

- Önbellek, artefakt, matris, işler arası bağımlılık ve el ile tetikleme yok (ADR-060 kapsam dışı). Her iş bağımlılıklarını yeniden indirir.
- Runner platformla aynı sunucuda (ürün sahibinin kabulü). Docker soketi host'ta root eşdeğeri; konteynerden kaçış host'u ele geçirir. INSTALL §11 runner'ı ayrı sanal makineye taşımayı ve isteğe bağlı gVisor'u tarif ediyor.
- İşlerin internet erişimi sunucunun ağına bağlı (açık soru Q9): erişim yoksa vekil sunucu (`CI_HTTP_PROXY`) veya yerel ayna gerekir.
- Secret maskeleme kazaları önler, kötü niyeti değil: bir adım secret'ı parçalayıp veya kodlayıp yazdırabilir. Secret'lar repoya yazabilen herkesin güvendiği değerler olmalı (README uyarısı).
- Güvenlik duvarı kuralı (INSTALL §3, `tayyar-ci` köprüsü) sözdizimi olarak hazır; trafiğe etkisi gerçek sunucuda doğrulanacak (P10-13 ile birlikte). Docker Desktop'ta köprüler arası yalıtım zaten platform ağlarını kesiyor (§4).
