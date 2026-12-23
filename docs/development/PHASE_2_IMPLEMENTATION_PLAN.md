# Faz 2: Authentication Uygulama Planı

> **Durum:** Onaylandı, uygulanıyor · **Tarih:** 2026-12-03 · **Onay:** ürün sahibi, "Faz 2 Authentication onayı"
> İlgili: [SECURITY_ARCHITECTURE §5, §7, §8](../architecture/SECURITY_ARCHITECTURE.md#5-kimlik-doğrulama) · [DATABASE_DESIGN §2.1, §6](../architecture/DATABASE_DESIGN.md#6-faz-2-migration-tasarımı) · [DEVELOPMENT_ROADMAP](DEVELOPMENT_ROADMAP.md#faz-2-authentication) · [PROJECT_STATUS](../PROJECT_STATUS.md)

Faz 2; kullanıcı oluşturma, giriş, oturum, MFA, parola işlemleri ve kullanıcı askıya alma özelliklerini sağlar. Tam RBAC (proje ve repo izinleri) Faz 3'tedir. Faz 2'de yalnızca **sistem rolü** kontrolü vardır.

## 1. Kesin kararlar (ürün sahibi, 2026-12-03)

| # | Karar | Kayıt |
|---|---|---|
| 1 | PostgreSQL tabanlı server-side session; JWT / `localStorage` yok | [ADR-011](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-011) |
| 2 | Argon2id (`@node-rs/argon2`) | [ADR-023](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-023) |
| 3 | Kullanıcı adı 3–32, küçük harf ASCII, benzersiz | [ADR-024](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-024) |
| 4 | Basit ve kontrollü periyodik görevler | [ADR-030](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-030) |
| 5 | `ADMIN` başlatmalı tek kullanımlık reset token | [ADR-031](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-031) |
| 6–7 | Şirket sahibi `AUDITOR`, sistem yöneticisi `ADMIN` | [ADR-026](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-026) |
| 8 | Proje oluşturma: `ADMIN`, `PROJECT_MANAGER` | [ADR-035](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-035) |
| 9 | Açık kayıt kapalı (ilk `ADMIN` CLI ile) | [ADR-036](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-036) |
| 10 | SSH: host 2222 → container 22 | [ADR-013](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-013) (Faz 5) |
| 11–12 | RPO ≤ 1 saat, RTO ≤ 4 saat | [ADR-034](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-034) (Faz 9–10) |
| 13 | Next.js telemetrisi geliştirme, Docker ve CI'da kapalı | [ADR-008](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-008) |

## 2. API yüzeyi (`/api/v1`)

| Uç | Kimlik | Açıklama |
|---|---|---|
| `POST /auth/login` | – (Origin) | `{ login, password }` → `ACTIVE` / `MFA_REQUIRED` / `MFA_ENROLLMENT_REQUIRED` + cookie |
| `POST /auth/logout` | session (her durum) | Mevcut oturumu iptal eder |
| `GET /auth/session` | session (her durum) | Kullanıcı, oturum durumu, CSRF token'ı |
| `POST /auth/mfa/verify` | `MFA_PENDING` | TOTP veya kurtarma kodu → yeni `ACTIVE` oturum |
| `POST /auth/mfa/totp/setup` | `ACTIVE` / `MFA_ENROLLMENT` | `{ password }` → secret + `otpauth://` URI |
| `POST /auth/mfa/totp/confirm` | `ACTIVE` / `MFA_ENROLLMENT` | `{ code }` → kurtarma kodları (bir kez) + yeni oturum |
| `POST /auth/mfa/totp/disable` | `ACTIVE` | `{ password, code }`; MFA zorunlu rollerde `403` |
| `POST /auth/mfa/recovery-codes` | `ACTIVE` | `{ password, code }` → yeni kodlar |
| `POST /auth/password/change` | `ACTIVE` | `{ currentPassword, newPassword, code? }` → diğer oturumlar iptal, oturum yenilenir |
| `POST /auth/password/reset` | – (Origin) | `{ token, newPassword }` → aktivasyon / sıfırlama, tüm oturumlar iptal |
| `GET /auth/sessions`, `DELETE /auth/sessions/:id` | `ACTIVE` | Oturum listesi / tek oturum iptali |
| `GET/POST /auth/tokens`, `DELETE /auth/tokens/:id` | `ACTIVE` (session) | PAT listeleme, oluşturma (değer bir kez), iptal |
| `GET /admin/users`, `POST /admin/users` | `ADMIN` | Liste; oluşturma → aktivasyon token'ı (bir kez) |
| `POST /admin/users/:id/suspend`, `/reactivate` | `ADMIN` | Askıya alma (oturumlar + PAT iptal) / geri alma; kendine uygulanamaz |
| `POST /admin/users/:id/role` | `ADMIN` | Sistem rolü; kendine uygulanamaz; hedefin oturumları iptal |
| `POST /admin/users/:id/password-reset` | `ADMIN` | Reset token'ı (bir kez), önceki token'lar geçersiz |
| `POST /admin/users/:id/mfa-reset` | `ADMIN` | `{ reason }`; kendine uygulanamaz; oturumlar + PAT iptal |
| `GET /admin/audit-logs` | `ADMIN`, `AUDITOR` | Sayfalı, salt okunur |

Varsayılan kural: her uç `ACTIVE` session ister. PAT (`Authorization: Bearer`) yalnızca açıkça izin verilen uçlarda kabul edilir; `auth/*` ve `admin/*` uçları PAT kabul etmez. Durum değiştiren her istek Origin kontrolünden, session'lı olanlar ayrıca CSRF token kontrolünden geçer.

## 3. İş kalemleri

| ID | İş | Test |
|---|---|---|
| P2-01 | Kararların ADR ve dokümanlara işlenmesi, bu plan, `PROJECT_STATUS.md` | Link kontrolü |
| P2-02 | Next.js telemetrisi geliştirmede kapalı (web script'leri), Prisma `CHECKPOINT_DISABLE` | Script içeriği |
| P2-03 | Prisma şeması + `phase2_auth` migration'ı (§6), elle SQL, CI'da `migrate diff` drift kontrolü | e2e: CHECK'ler, audit_logs UPDATE/DELETE/TRUNCATE reddi |
| P2-04 | Config (`APP_ORIGINS`, `TRUSTED_PROXIES`, `MFA_ENCRYPTION_KEY(_FILE)`, `SCHEDULER_ENABLED`), kripto yardımcıları (token, SHA-256, AES-256-GCM, base32, TOTP), istek bağlamı (IP, UA, request id) | Unit: RFC 6238 vektörleri, şifreleme, config |
| P2-05 | `AuditService` (aynı transaction, gizli veri yok) | Unit + e2e |
| P2-06 | `PasswordService` (Argon2id, politika, sahte doğrulama) | Unit |
| P2-07 | `SessionService`, `AuthGuard`, `OriginGuard`/CSRF, `SystemRoleGuard`, throttler | Unit + e2e |
| P2-08 | Login / logout / session, kademeli gecikme, başarısız giriş kayıtları | e2e |
| P2-09 | Yönetici kullanıcı işlemleri + kişisel namespace | e2e |
| P2-10 | Parola değiştirme, aktivasyon / sıfırlama tamamlama | e2e |
| P2-11 | MFA: TOTP kurulumu, doğrulama, kurtarma kodları, zorunlu MFA, yönetici sıfırlaması | e2e |
| P2-12 | PAT: oluşturma, listeleme, iptal, Bearer doğrulama | e2e |
| P2-13 | Zamanlanmış temizlik işleri (`@nestjs/schedule` + advisory lock) | e2e |
| P2-14 | CLI: ilk `ADMIN` (`admin:create`) | e2e |
| P2-15 | Web: giriş, MFA, parola belirleme, güvenlik ayarları, kullanıcı yönetimi ekranları | Bileşen testleri |
| P2-16 | Nonce tabanlı CSP (web) | e2e / header kontrolü |
| P2-17 | `PROJECT_STATUS.md`, Faz 2 test raporu | – |

Yeni bağımlılıklar: `@node-rs/argon2` (ADR-023), `@nestjs/throttler`, `@nestjs/schedule` (first-party, ADR-030), web'de QR için `qrcode`. TOTP ve base32 bağımlılıksız yazılır.

## 4. Tamamlanma kriterleri ve test eşlemesi

Her özelliğin pozitif ve negatif testi vardır. Ürün sahibinin istediği kritik senaryolar:

| # | Senaryo | Beklenen |
|---|---|---|
| A1 | Başarısız login (yanlış parola, olmayan kullanıcı, parolası belirlenmemiş, askıdaki kullanıcı) | Hepsi aynı `401` gövdesi; `auth.login.failed` audit kaydı; parola audit'te yok |
| A2 | Brute-force: aynı hesaba 5 hatalı deneme | 6. deneme doğru parolayla bile `429`; olmayan kullanıcı adında da aynı davranış; IP limiti aşılınca `429` |
| A3 | Session fixation | Login öncesi gelen cookie login sonrası geçersiz; yeni cookie farklı |
| A4 | Session rotation | MFA doğrulaması ve parola değişiminde token değişir, eski token `401` |
| A5 | CSRF | Session'lı POST'ta token yok / yanlış → `403`; yabancı `Origin` → `403` (login dahil); doğru token + origin → başarılı |
| A6 | Süresi dolmuş session | Idle veya mutlak süre geçmişse `401`; iptal edilmiş session `401` |
| A7 | Kullanıcı askıya alma | Oturumlar `401`, PAT `401`, yeni login `401`, audit kaydı; geri alındığında eski oturum ve PAT'ler geçersiz kalır |
| A8 | MFA doğrulaması | Doğru kod → `ACTIVE`; yanlış kod → `401`; aynı kodun tekrarı reddedilir; 5 hata → oturum iptal; `MFA_PENDING` oturumla korumalı uç `401/403` |
| A9 | Kurtarma kodu tekrar kullanımı | İlk kullanım başarılı, ikinci kullanım reddedilir |
| A10 | Reset token tekrar kullanımı | İkinci kullanım reddedilir; süresi dolmuş ve yeni token'la geçersizleşen token reddedilir |
| A11 | Yetkisiz parola sıfırlama | Oturumsuz `401`; `USER`/`AUDITOR`/`PROJECT_MANAGER` `403`; PAT ile `401`; MFA'sız `ADMIN` (`MFA_ENROLLMENT`) reddedilir |
| A12 | Zorunlu MFA | MFA'sız `ADMIN` girişte yalnızca kurulum yapabilir; `ADMIN` MFA'yı kapatamaz |
| A13 | Parola değişikliği | Diğer oturumlar `401`; yanlış mevcut parola `401`; politika ihlali `400` |
| A14 | Audit değiştirilemezliği | `tayyar_app` ile UPDATE/DELETE/TRUNCATE reddedilir |
| A15 | Gizli değer loglanmaz | Testler sırasında yakalanan log çıktısında parola, session/reset/PAT token'ı, TOTP secret'ı yok |
| A16 | İlk `ADMIN` | CLI ilk admin'i ve aktivasyon token'ını üretir; aktif `ADMIN` varken reddeder |
| A17 | Mevcut testler | Faz 1 testlerinin tamamı geçer, CI yeşil |
