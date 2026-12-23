# Faz 10 Test Raporu: Production (Staging)

> **Tarih:** 2026-12-08 · **Kapsam:** P10-01 – P10-12 ([plan](PHASE_10_IMPLEMENTATION_PLAN.md), [ADR-056](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-056)) · **Açık:** P10-13 (şirket sunucusuna kurulum, sunucu bekleniyor) · **Durum:** Ürün sahibi onayı bekleniyor

## 1. Özet

Ürün sahibinin kararları doğrultusunda (önce staging, sertifika dosyadan, yalnızca şirket ağı/VPN, yerleşik izleme ve e-posta alarmları) üretim yapılandırması hazırlandı. Yapılandırma yerel staging ortamında baştan sona denendi. Şirket sunucusu henüz olmadığı için **gerçek sunucuya kurulum (P10-13) yapılmadı**. Sunucuya özgü üç adım staging'de (macOS üzerinde Docker Desktop) çalıştırılamadı ve kılavuzda "sunucuda doğrulanacak" diye işaretli: güvenlik duvarı kuralları, systemd zamanlayıcısının gerçekten çalışması, `chattr +a`.

- **Üretim yapılandırması:**
  - `docker-compose.prod.yml` kendi başına yeterli; staging aynı dosyayı küçük bir override ile kullanıyor.
  - Secret'lar yalnızca dosyada. TLS sertifikası dosyadan.
  - Migration ayrı bir işte; API DDL yetkisi olmadan çalışıyor.
  - Tüm servislerde limitler, log döndürme ve sertleştirme.
- **Alarmlar (ADR-056 §7):** Disk, uzun yazma dondurma, yedek yaşı ve hatası, audit zinciri, başarısız e-posta ve uzlaştırma bulguları alarm açıyor. Etkin ADMIN'lere yalnızca durum değişince ve 24 saatte bir hatırlatma olarak e-posta gidiyor. Genel bakış ekranında Alarmlar bölümü var.
- **Güvenlik:**
  - ZAP (HTTPS) FAIL 0, WARN 0.
  - Dört imajda düzeltilebilir yüksek/kritik açık 0 (Trivy, CI'da her push'ta).
  - TLS 1.0/1.1 reddediliyor.
  - Tarayıcı duman testinde CSP ihlali 0.
  - Ayrıntı: [ZAP_REPORT_PHASE_10](../security/ZAP_REPORT_PHASE_10.md).
- **DR tatbikatı (çıkış kriteri J9):** Staging tamamen silinip yedekten yeni kuruluma geri getirildi. Veri, audit zinciri, MFA, Git ve SSH host anahtarı aynı çıktı. Geri yüklemeden çalışır duruma 25 saniye sürdü ([DISASTER_RECOVERY](../operations/DISASTER_RECOVERY.md) §4).
- **Kılavuzlar (J10):** [INSTALL](../operations/INSTALL.md) (kurulum, güvenlik duvarı, güncelleme, geri dönüş, secret rotasyonu), [DISASTER_RECOVERY](../operations/DISASTER_RECOVERY.md), [RUNBOOK](../operations/RUNBOOK.md) §6 (alarmlar).
- **Faz sırasında bulunan eksik:** MFA anahtar rotasyonu belgede vardı ama kodda yoktu. Uygulandı (ADR-056 §12), test edildi ve staging'de üç kez yapıldı.

Migration: `20261208090000_phase10_system_alerts`. Yeni npm bağımlılığı yok. Yeni araçlar yalnızca CI ve staging'de: Trivy 0.69.3 (digest sabit), Mailpit (staging), ZAP (elle).

| Paket | Test | Sonuç |
|---|---|---|
| `scripts` (yasak API denetleyicisi) | 6 | ✅ 6/6 |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `packages/shared` | 187 | ✅ 187/187 |
| `apps/api` unit (Faz 10: +15) | 449 | ✅ 449/449 |
| `apps/api` e2e (gerçek PostgreSQL `tayyar_test`, gerçek `git`; Faz 10: +7) | 568 | ✅ 568/568 (47 dosya) |
| `apps/web` (Faz 10: +2) | 324 | ✅ 324/324 |
| Tarayıcı duman testi (HTTPS staging, Chrome, Git HTTPS ve SSH) | 29 adım | ✅ 29/29, CSP ihlali 0, beklenmeyen konsol hatası 0 (son imajlarla, MFA rotasyonundan sonra) |
| Staging kontrolleri (TLS, secret'lar, sertleştirme, SMTP, alarmlar, yedek, rotasyonlar) | §4 | ✅ |
| DR tatbikatı | 11 kontrol | ✅ (§5) |
| OWASP ZAP (HTTPS) ve Trivy (4 imaj) | – | ✅ FAIL/WARN 0, yüksek/kritik 0 |

`pnpm lint` (yasak API kontrolü dahil), `pnpm typecheck`, `pnpm db:drift` ("No difference detected") ve `pnpm build` temiz. CI son commit'lerde yeşil (lint/test/build, gitleaks, Docker imajları + Trivy + compose ve `nginx -t` doğrulaması).

## 2. Tamamlanma kriterleri (J1–J11)

| # | Kriter | Kanıt | Sonuç |
|---|---|---|---|
| J1 | TLS | Staging: TLS 1.2/1.3 sertifika doğrulamasıyla, 1.0/1.1 el sıkışması reddedildi; HTTP/2; HSTS `max-age=31536000` yalnızca HTTPS'te; `http://…/x?y` → `308 https://…/x?y`; staging CA'sını tanımayan istemci reddedildi; Git HTTPS `clone`/`push`. Sertifika yenileme: dosya değişince eski sertifika sunulmaya devam etti, `--force-recreate nginx`'ten sonra yenisi sunuldu (kılavuza yazıldı). CI: TLS'li yapılandırmayla `nginx -t` | ✅ |
| J2 | Secret'lar | Unit: `*_FILE` okuma, ikisi birden verilirse ret, boş dosya kuralları (yalnızca `smtp_password` ve `mfa_previous_encryption_key` boş olabilir), hata mesajlarında değer yok. Staging: her konteynerin `docker inspect` ortamında secret değeri yok; PostgreSQL rol parolaları `pg_read_file` ile dosyadan; secret dosyaları `0644`, dizin `0700` (konteyner kullanıcıları 70/101/10001 okuyabiliyor). `deploy.mjs secrets` var olan dosyaya dokunmuyor | ✅ |
| J3 | Migration | `migrate` servisi `tayyar_migrator` ile çalışıp çıkıyor, `api` onun başarısını bekliyor; API imajında Prisma CLI yok (CI). Boş veritabanında tam migration; ikinci çalıştırma ve DR sonrası "No pending migrations to apply." | ✅ |
| J4 | Sertleştirme | Tüm servisler root olmayan kullanıcı, salt okunur, `cap_drop: ALL`, `no-new-privileges`, bellek/CPU/`pids` limiti, `json-file` 10 MB × 5 (`docker inspect`). Runtime imajlarında npm/npx/corepack/yarn yok (CI). Trivy: 4 imajda düzeltilebilir yüksek/kritik 0 | ✅ |
| J5 | Ağ | PostgreSQL ve iç API hiçbir porta yayınlanmıyor; `data`, `app`, `gitint` iç ağlar; yalnızca `api` `egress-smtp`'de; staging portları yalnızca `127.0.0.1`'de. İzin listesi: liste dışı `403`. `edge` ve `egress-smtp` sabit köprü adlı (`tayyar-edge`, `tayyar-smtp`); `DOCKER-USER` kurallarının sözdizimi ve sırası Linux konteynerinde denendi, **trafiğe etkisi sunucuda doğrulanacak** | ✅ (güvenlik duvarı: P10-13) |
| J6 | E-posta | Staging Mailpit STARTTLS zorunlu, iç CA'lı sertifika: parola sıfırlama ve alarm e-postaları teslim edildi; başka CA ile `ESOCKET` (teslim yok, yeniden deneme planlandı), doğru CA ile yeniden denemede teslim | ✅ |
| J7 | Alarmlar | Unit 15 (koşullar, eşikler, plan: aç/kritikleştir/hatırlat/güncelle/kapat) + e2e 5 (yetki, tam yaşam döngüsü, e-posta yalnızca etkin ADMIN'e, tür başına tek açık kayıt veritabanında, gerçek yazma dondurma dosyasıyla değerlendirme) + bileşen 2. Staging: yedek ve e-posta alarmları açıldı, e-postaları geldi; gerçek yedekten sonra yedek alarmı kapandı | ✅ |
| J8 | Staging regresyonu (çıkış kriteri) | Tarayıcı duman testi HTTPS'te (Git HTTPS ve SSH dahil), CSP ihlali 0; ZAP FAIL/WARN 0 (§3) | ✅ |
| J9 | DR tatbikatı (çıkış kriteri) | §5 | ✅ |
| J10 | Kılavuzlar (çıkış kriteri) | INSTALL (kurulum, güvenlik duvarı, güncelleme, geri dönüş, secret rotasyonu ve her rotasyonun staging sonucu), DISASTER_RECOVERY, RUNBOOK §6, systemd birimleri (`systemd-analyze verify` geçerli) | ✅ |
| J11 | Mevcut testler | Faz 1–9 testleri geçiyor; yeni yönetim rotası route kapsama testinde; CI yeşil | ✅ |

## 3. Güvenlik taraması

Ayrıntı ve komutlar: [ZAP_REPORT_PHASE_10](../security/ZAP_REPORT_PHASE_10.md). Kısaca:

- **ZAP tam tarama (HTTPS, kimliksiz):** FAIL 0, WARN 0, PASS 113. DOM XSS kuralı (40026) ZAP'ın kendisi o kuralda kapandığı için atlandı (üç deneme). Bu, raporda gerekçesiyle yazılı.
- **Trivy:** ilk taramada 27 yüksek bulgu (Node'un npm'i ve Alpine paketleri) çıktı. Hepsi imaj sertleştirmesiyle kapandı; CI her push'ta tarıyor.
- **Duman testinin bulduğu:** Nginx ile uygulama aynı güvenlik başlığını (CSP, `nosniff`) iki kez gönderiyordu. Nginx artık uygulama göndermediyse ekliyor.

## 4. Staging kontrolleri

`node scripts/deploy.mjs staging …` (`docker-compose.prod.yml` + `docker-compose.staging.yml`): HTTPS `127.0.0.1:8443`, SSH `127.0.0.1:2223`, TLS'li Mailpit. Sertifikalar staging CA'sından (`deploy.mjs staging-certs`).

| Kontrol | Sonuç |
|---|---|
| Boş kurulum: PostgreSQL rolleri dosyadan, migrate, API, git-ssh, web, nginx `healthy` | ✅ |
| İlk ADMIN `admin-create` ops servisiyle; etkin ADMIN varken ret | ✅ |
| Hiçbir konteynerin ortamında secret değeri yok | ✅ |
| Yedek `ops` servisiyle (yazma dondurma ~5 sn, şifreli, imzalı); "Yedek" alarmı kapandı | ✅ |
| Audit çapa dosyası yazılıyor; `chattr +a` ile ekleme çalışıyor, üzerine yazma/silme `EPERM` (Linux konteynerinde) | ✅ |
| SMTP STARTTLS + CA doğrulaması; yanlış CA reddedildi | ✅ |
| TLS sertifikası yenileme (`--force-recreate nginx`) | ✅ |
| `tayyar_app` parolası rotasyonu (`\password`): ağ üzerinden yanlış parola reddedildi, yenisiyle API `healthy`, PostgreSQL günlüğünde parola yok | ✅ |
| İç SSH token'ı rotasyonu: yalnızca `git-ssh` yeniden oluşturulunca SSH `clone` reddedildi, `api` + `git-ssh` birlikte oluşturulunca çalıştı | ✅ |
| MFA anahtar rotasyonu: k1→k2 `mfa-rekey` ile (audit `system.mfa.rekeyed`), k2→k3 girişle, k3→k1 yeniden; eski anahtar olmadan giriş reddedildi (fail closed), `mfa-rekey` bilinmeyen kimliği sayıp `1` ile çıktı | ✅ |
| `smtp_password`, `tayyar_migrator` parolası, yedek anahtarı rotasyonu | Denenmedi (staging relay'i oturumsuz; migrator aynı yol; yedek anahtarı yalnızca dosya değişimi). Kılavuzda belirtildi |

## 5. DR tatbikatı (P10-11, J9)

Ayrıntı: [DISASTER_RECOVERY](../operations/DISASTER_RECOVERY.md) §4. Akış: yedek → yığın ve tüm volume'ler silindi, iki anahtar dışındaki tüm secret'lar silindi → yeni secret'lar, yalnızca PostgreSQL, SSH host anahtarları geri kondu → geri yükleme → yığın → doğrulama.

| Kontrol | Sonuç |
|---|---|
| Kullanıcı/proje/repo/açık PR sayıları (4/0/0, 3, 5+0, 1) | aynı |
| `yonetici` girişi + TOTP (aynı MFA anahtarı) | ✅ |
| Audit zinciri (101 kayıt), çapa bulgusu | sağlam, 0 |
| HTTPS `clone` (yeni PAT), HEAD, `git fsck` | `d4160153ae21` aynı, temiz |
| Geri yükleme: manifest ve bundle doğrulaması, fsck hatası | ✅, 0 |
| Uzlaştırma | `"clean": true` |
| SSH host anahtarı parmak izleri (ED25519, ECDSA) | aynı |
| `migrate` geri yüklemeden sonra | "No pending migrations to apply." |
| Süre: geri yüklemeden çalışır duruma | **25 sn** (yedek 6, yeni kurulum 6, geri yükleme 1, başlatma 18) |
| Önbelleksiz imaj derlemesi (geliştirme makinesi) | 76 sn |

Bu tatbikat 5 repo ve yaklaşık 140 KB veriyle yapıldı. Gerçek RTO, şirket sunucusunda gerçek veriyle ilk tatbikatta (P10-13) ölçülmeli. RPO/RTO hedefi hâlâ ürün sahibinin kararını bekliyor (ADR-050 §1).

## 6. Mutasyon (bozma) denemeleri

| İş | Deneme | Yakalayan |
|---|---|---|
| P10-07 alarmlar | Kapanışta yazılan `system.alert.resolved` audit kaydı silindi | `alerts` e2e |
| P10-12 MFA rotasyonu | Girişte yeni anahtarla yeniden şifreleme kaldırıldı | `mfa-rekey` e2e |
| P10-07 rota | (Bilerek değil) yeni `AlertsController` kapsama listesine eklenmeyi unutmuştu | `admin-route-coverage` unit ilk çalıştırmada yakaladı |

## 7. Bilinen sınırlar ve açık kalemler

- **P10-13 Şirket sunucusuna kurulum:** sunucu gelince. Kılavuzla kurulum, güvenlik duvarı ve systemd doğrulaması, `chattr +a`, gerçek SMTP relay'i, duman testi ve gerçek veriyle DR tatbikatı.
- **Q5 (alan adı, sertifika kaynağı):** açık. Yapılandırma her kaynaktan gelen dosyayla çalışır.
- **RPO/RTO:** ürün sahibi kararı bekleniyor. Bugün gece yedeği ve 26 saatlik alarm eşiği var.
- **`migrate` imajı 1,54 GB:** Prisma CLI için geliştirme bağımlılıkları. Yalnızca kurulum ve güncellemede çalışıp çıkıyor.
- **ZAP DOM XSS kuralı:** bu ortamda ZAP'ı çökerttiği için çalıştırılamadı (§3).
- **Güvenlik runbook'larından ikisi** (sızan PAT/SSH anahtarına müdahale, hesap ele geçirme şüphesi) Faz 10 planında yoktu ve hâlâ açık ([security/](../security/README.md)).
