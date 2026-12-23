# Faz 10: Production Uygulama Planı

> **Durum:** Uygulanıyor · **Tarih:** 2026-12-07 · **Onay:** ürün sahibi (Faz 9 onayı: "onaylıyorum"; sunucu henüz yok → önce staging; domain/TLS belli değil → dosyadan sertifika; yalnızca şirket ağı/VPN; basit yerleşik izleme)
> İlgili: [ADR-056](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-056) · [ADR-008](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-008) · [ADR-048](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-048) §8 · [ADR-050](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-050) · [SECURITY §9–11](../architecture/SECURITY_ARCHITECTURE.md#9-altyapı-ve-ağ-izolasyonu)

Faz 10 platformu şirket sunucusuna kurulabilir hâle getirir: TLS, secret dosyaları, ayrı migration işi, kaynak ve log sınırları, SMTP çıkışı, alarm e-postaları, zamanlanmış yedek ve kurulum/DR kılavuzları. Sunucu henüz olmadığı için her şey önce yerel bir **staging** kurulumunda, üretimle aynı compose yapılandırmasıyla test edilir.

## 1. Kararlar

| # | Karar | Kaynak |
|---|---|---|
| 1 | Üretim yapılandırması `docker-compose.prod.yml`; staging = prod + yerel farklar | ADR-056 §1 |
| 2 | TLS sertifikası ve anahtarı dosyadan; 80 → 443; TLS 1.2/1.3, HSTS | ADR-056 §2 |
| 3 | Erişim yalnızca şirket ağı/VPN; Nginx'te isteğe bağlı izin listesi dosyası (`NGINX_ALLOWLIST`) | ADR-056 §3 |
| 4 | Tüm secret'lar dosyadan (compose `secrets:`); MFA ve yedek anahtarı sunucu dışında da | ADR-056 §4 |
| 5 | `migrate` tek seferlik servisi; API DDL yetkisiyle çalışmaz | ADR-056 §5 |
| 6 | Servis başına bellek/CPU/süreç limiti; log döndürme | ADR-056 §6 |
| 7 | Yerleşik alarmlar: 15 dk'da bir değerlendirme, durum değişince ADMIN'lere e-posta, panelde liste | ADR-056 §7 |
| 8 | `api` için ayrı `egress-smtp` ağı; şirket CA'sı `NODE_EXTRA_CA_CERTS` ile | ADR-056 §8 |
| 9 | `backup`/`restore`/`reconcile` compose `ops` profilinde; systemd timer'ları | ADR-056 §9 |
| 10 | İmajlar sunucuda derlenir; CI'da Trivy taraması | ADR-056 §10 |
| 11 | DR tatbikatı staging'de, süre ölçülür (hedef yok, Q8) | ADR-056 §11 |

## 2. Ortamlar

| | Geliştirme | Staging (yerel) | Üretim |
|---|---|---|---|
| Compose | `docker-compose.yml` + `.dev.yml` | `docker-compose.prod.yml` + `.staging.yml` (`node scripts/deploy.mjs staging …`) | `docker-compose.prod.yml` |
| Adres | `http://127.0.0.1:3000` | `https://127.0.0.1:8443` (80 → `127.0.0.1:8088`), SSH `127.0.0.1:2223` | `https://<şirket adresi>`, SSH 2222 (Q7) |
| Sertifika | yok | `scripts/deploy.mjs staging-certs` iç CA'sı | şirket sertifikası / iç CA |
| Secret'lar | `.env` | `scripts/deploy.mjs secrets` → `.staging/secrets/` (git-ignored) | `scripts/deploy.mjs secrets --dir /etc/tayyar/secrets` (dizin `0700`) |
| E-posta | Mailpit (düz) | Mailpit, STARTTLS + iç CA, `egress-smtp` ağında | şirket relay'i |
| `MFA_ENFORCE` | `false` olabilir | `true` | `true` (zorunlu) |

## 3. Yeni bileşenler

| Bileşen | Açıklama |
|---|---|
| `docker-compose.prod.yml` | Kendi başına yeterli: TLS'li Nginx (8443/8080), `secrets:`, `migrate` servisi, limitler, log ayarı, `egress-smtp`, `ops` profili (backup/restore/reconcile/admin-create), çapa dosyası dizini, port yayınları (443, 80, 2222) |
| `docker-compose.staging.yml`, `infrastructure/staging/` | Staging farkları: TLS'li Mailpit, iç `egress-smtp`, `127.0.0.1` portları, yönlendirme portu |
| `infrastructure/production/tayyar.env.example` | Üretim ayarları şablonu (secret yok) |
| `infrastructure/nginx/nginx.prod.conf`, `tayyar/` | TLS sunucu bloğu, HTTP → HTTPS, HSTS, izin listesi; güvenlik başlıkları, yönlendirmeler ve limitler geliştirmeyle ortak `tayyar/` dosyalarında |
| `infrastructure/docker/postgres/init/01-roles.sql` | `TAYYAR_*_PASSWORD_FILE` → rol parolaları, `pg_read_file` ile (ilk kurulumda) |
| API Dockerfile `migrate` hedefi | Prisma CLI + migration'lar; yalnızca `migrate deploy` (`infrastructure/docker/migrate.mjs`) |
| `scripts/deploy.mjs` | `secrets` (staging ve üretim), `staging-certs`, `staging <compose argümanları>` (kabuksuz) |
| Alarm modülü (API) | `system_alerts` tablosu, değerlendirme işi, e-posta şablonu `system_alert`, `GET /api/v1/admin/alerts`, genel bakışta liste |
| `infrastructure/systemd/` | `tayyar-backup.service/.timer` örnekleri |
| `docs/operations/INSTALL.md` | Sunucu gereksinimleri, güvenlik duvarı ve VPN, sertifika, secret'lar, ilk kurulum, ilk ADMIN, güncelleme ve geri dönüş |
| `docs/operations/DISASTER_RECOVERY.md` | DR prosedürü ve tatbikat kaydı |

## 4. İş kalemleri

| ID | İş | Test |
|---|---|---|
| P10-01 | ADR-056, plan, yol haritası, durum | – |
| P10-02 | Secret dosyaları: PostgreSQL init betiği, API'de kalan `_FILE` desteği, compose `secrets:`, `scripts/deploy.mjs secrets` | Unit: `_FILE` okuma ve hata mesajlarında değer yok; staging'de rol parolaları dosyadan |
| P10-03 | `migrate` hedefi ve servisi; API migrate bitmeden başlamaz | Staging: boş veritabanında migrate → API; ikinci çalıştırma "No pending migrations" |
| P10-04 | Nginx TLS yapılandırması, HTTP → HTTPS, HSTS, izin listesi, staging iç CA'sı | Staging: `curl --cacert` ile TLS 1.2/1.3, 1.1 reddi, yönlendirme, başlıklar; izin listesi dışı `403`; Git HTTPS clone/push |
| P10-05 | Kaynak limitleri, log döndürme, `pids_limit`, sağlık kontrolleri tüm servislerde | Staging: `docker inspect` ile limitler ve log ayarları; sağlık durumları |
| P10-06 | `egress-smtp`, SMTP ayarlarının prod compose'a geçişi, `NODE_EXTRA_CA_CERTS`; staging Mailpit STARTTLS | Staging: test e-postası ve parola sıfırlama TLS ile; yanlış CA ile gönderim başarısız (doğrulama kapalı değil) |
| P10-07 | Alarmlar: tablo, değerlendirme işi, e-posta, audit, API, panel | Unit: koşullar ve eşikler; e2e: açılma/kapanma, tek e-posta, 24 saat hatırlatma, AUDITOR okur, diğerleri `403`; bileşen testi |
| P10-08 | `ops` profili (backup/restore/reconcile), çapa dosyası dizini, systemd birimleri | Staging: `docker compose run --rm backup`; çapa dosyası yazılıyor |
| P10-09 | CI: Trivy imaj taraması; prod compose doğrulaması (`docker compose config`) | CI yeşil |
| P10-10 | Staging tam regresyon: tarayıcı duman testi (HTTPS), SSH ve HTTPS Git, ZAP taraması TLS'e karşı | 0 CSP ihlali, kritik/yüksek 0 |
| P10-11 | DR tatbikatı | Yedek → yığın silinir → yeni kurulum → geri yükleme → giriş, MFA, `git clone`, uzlaştırma temiz; süre ölçümü |
| P10-12 | Kurulum ve DR kılavuzları, README, test raporu | – |
| P10-13 | Şirket sunucusuna kurulum | Sunucu gelince; kılavuzla kurulum ve duman testi (açık bağımlılık) |

## 5. Tamamlanma kriterleri

| # | Kriter | Beklenen |
|---|---|---|
| J1 | TLS | Yalnızca HTTPS (80 yönlendirir), TLS 1.2/1.3, HSTS; sertifika dosyadan; Git HTTPS çalışıyor |
| J2 | Secret'lar | Üretim yapılandırmasında ortam değişkeninde secret yok; `docker inspect` ve imajlarda secret görünmüyor |
| J3 | Migration | API DDL yetkisi olmadan çalışıyor; migration ayrı işte |
| J4 | Sertleştirme | Root olmayan, salt okunur, yetenekler kapalı, limitler ve log döndürme tüm servislerde; Trivy'de düzeltilebilir kritik/yüksek yok |
| J5 | Ağ | PostgreSQL ve iç API dışarı kapalı; yalnızca `api` SMTP çıkışında; izin listesi çalışıyor |
| J6 | E-posta | TLS'li SMTP sertifika doğrulamasıyla çalışıyor; yanlış CA reddediliyor |
| J7 | Alarmlar | Her koşul alarm açıyor ve kapatıyor; e-posta yalnızca durum değişince ve 24 saatte bir hatırlatma |
| J8 | Staging regresyonu (çıkış kriteri) | Duman testi, Git (HTTPS ve SSH), ZAP staging'de geçiyor |
| J9 | DR tatbikatı (çıkış kriteri) | Belgelenmiş ve başarılı; süre kayıtlı |
| J10 | Kılavuzlar (çıkış kriteri) | Kurulum, güncelleme, geri dönüş, yedek, DR, secret rotasyonu `docs/` altında |
| J11 | Mevcut testler | Faz 1–9 testleri geçer; CI yeşil |

Sunucuya kurulum (P10-13) sunucu geldiğinde yapılır; J1–J11 staging'de karşılanınca Faz 10 raporu bu açık kalemi açıkça belirtir.
