# Faz 2 Test Raporu: Authentication

> **Tarih:** 2026-12-03 · **Kapsam:** P2-01 – P2-17 ([plan](PHASE_2_IMPLEMENTATION_PLAN.md)) · **Durum:** Ürün sahibi onayı bekliyor. Faz 3'e geçilmedi.

## 1. Özet

Faz 2 kararlarının (ADR-029 – ADR-037) tamamı uygulandı ve test edildi. Kapsanan işler: PostgreSQL'de sunucu taraflı oturumlar, Argon2id, CSRF ve Origin kontrolü, kademeli brute-force gecikmesi, TOTP MFA ve kurtarma kodları, yönetici kullanıcı işlemleri, tek kullanımlık aktivasyon ve sıfırlama bağlantıları, PAT, audit (append-only), periyodik temizlik, ilk `ADMIN` CLI'ı, web ekranları ve nonce tabanlı CSP.

| Paket | Test | Sonuç |
|---|---|---|
| `scripts` (yasak API denetleyicisi) | 4 | ✅ 4/4 |
| `packages/shared` (zod şemaları, parola politikası) | 27 | ✅ 27/27 |
| `apps/api` unit | 67 | ✅ 67/67 |
| `apps/api` e2e (gerçek PostgreSQL 18, `tayyar_app` rolüyle) | 124 | ✅ 124/124 |
| `apps/web` (bileşenler, API istemcisi, CSP/proxy) | 55 | ✅ 55/55 |
| Tarayıcı duman testi (`apps/web/scripts/ui-smoke.mjs`, Chrome) | 13 adım | ✅ (bkz. §4) |

`pnpm lint` (yasak API kontrolü dahil), `pnpm typecheck`, `pnpm db:drift`, `pnpm build` temiz.

Testleri çalıştırmak için:

```bash
pnpm db:up && pnpm db:migrate
pnpm lint && pnpm test && pnpm test:e2e && pnpm build
```

## 2. Tamamlanma kriterleri (A1–A17) ve testler

Dosya adları `apps/api/test/` altındadır, aksi belirtilmedikçe.

| # | Kriter | Testler | Sonuç |
|---|---|---|---|
| A1 | Başarısız login: hepsi aynı `401`, audit'te parola yok | `auth.e2e-spec.ts` › *A1: every failure gives the same 401 and is audited without the password* (yanlış parola, olmayan kullanıcı, aktive edilmemiş, askıdaki kullanıcı); *rejects unknown fields and oversized passwords*; web: `login.test.tsx` › *shows a generic error on bad credentials and clears the password* | ✅ |
| A2 | Brute-force | `auth.e2e-spec.ts` › *A2: 5 wrong passwords lock the account progressively; no password check while locked*, *unknown usernames lock the same way*, *limits login to 20 requests per minute per IP*; unit: `login-attempts.service.spec.ts` (1/2/4/8/15 dk); web: *shows the lock-out wait from Retry-After* | ✅ |
| A3 | Session fixation | `auth.e2e-spec.ts` › *session fixation: a cookie brought to login is revoked and replaced* | ✅ |
| A4 | Session rotation | `mfa.e2e-spec.ts` › *right code -> new ACTIVE session; the pending token dies…*, *ADMIN: enrollment session -> … rotated ACTIVE session*, *ends every other session and rotates the current one*; `auth.e2e-spec.ts` › *the CSRF token changes when the session is rotated* | ✅ |
| A5 | CSRF | `auth.e2e-spec.ts` › *logout without, with a wrong, or with another session's token is 403*, *rejects login without Origin and Referer*, *rejects a foreign Origin, even with a valid Referer*; `admin-users.e2e-spec.ts` › *admin routes need the CSRF token*, *completing a reset needs an allowed Origin*; `mfa.e2e-spec.ts` › *verify needs the CSRF token and an allowed Origin*; `pat.e2e-spec.ts` › *a Bearer header does not bypass the Origin check*; web: `api.test.ts` › *sends the CSRF header on mutations only* | ✅ |
| A6 | Süresi dolmuş session | `auth.e2e-spec.ts` › *expires after the idle timeout (8h)*, *activity extends the idle window but never the absolute limit (7d)*, *an MFA enrollment session … expires after 15 minutes*, *logout with the right token ends the session*; `mfa.e2e-spec.ts` › *the pending session expires after 5 minutes*, *elevated roles get a 1 hour idle limit after MFA* | ✅ |
| A7 | Askıya alma | `admin-users.e2e-spec.ts` › *suspension ends sessions and PATs and blocks login; reactivation does not revive them*; `auth.e2e-spec.ts` › *A7 (part)…*; `pat.e2e-spec.ts` › *A7: suspension invalidates the PAT…*, *a PAT stops working as soon as the user is not ACTIVE*. SSH anahtarı engeli: SSH Faz 5'te geldiği için tasarım düzeyinde (§6) | ✅ (SSH hariç) |
| A8 | MFA doğrulaması | `mfa.e2e-spec.ts` › *pending session: only verify, session info and logout*, *right code … cannot be replayed*, *accepts ±1 step of clock drift but not 2*, *the 5th wrong code ends the pending session*; unit: `crypto.spec.ts` (RFC 6238 vektörleri); web: `login.test.tsx` › `MfaVerifyForm` (4 test) | ✅ |
| A9 | Kurtarma kodu tekrarı | `mfa.e2e-spec.ts` › *a code works once; reuse is rejected*, *two parallel uses of one code: exactly one succeeds*, *regenerating … invalidates every earlier code* | ✅ |
| A10 | Reset token tekrarı | `admin-users.e2e-spec.ts` › *activation sets the password once; the link cannot be reused*, *two concurrent uses of one link: exactly one succeeds*, *unknown, forged and expired tokens get the same answer*, *a new link revokes the previous one…*, *a link of a suspended user does not work*; web: `setup-password-form.test.tsx` › *explains a used or expired link* | ✅ |
| A11 | Yetkisiz parola sıfırlama | `admin-users.e2e-spec.ts` › *no session: 401 everywhere*, *USER / PROJECT_MANAGER / AUDITOR gets 403 on every admin user route*, *an ADMIN who has not set up MFA cannot use admin routes*, *an ADMIN cannot reset, suspend or demote themselves*; `pat.e2e-spec.ts` › *PATs are refused on auth/\* and admin/\* routes, even an ADMIN's*; web: `admin-users.test.tsx` › *is not shown to non-ADMIN roles* | ✅ |
| A12 | Zorunlu MFA | `auth.e2e-spec.ts` › *A11 (part): an ADMIN without MFA only gets an enrollment session*; `mfa.e2e-spec.ts` › *ADMIN and AUDITOR cannot disable MFA*, *… an ADMIN target must enroll again*; `pat.e2e-spec.ts` › *an ADMIN in MFA enrollment cannot create tokens*; web: `security-settings.test.tsx` › *does not offer to disable MFA for ADMIN and AUDITOR*, `mfa-setup-flow.test.tsx` | ✅ |
| A13 | Parola değişikliği | `mfa.e2e-spec.ts` › *rejects a wrong current password (401) and policy violations (400)*, *MFA users must add a valid code*, *ends every other session and rotates the current one*; web: `security-settings.test.tsx` › *asks for an MFA code on password change…* | ✅ |
| A14 | Audit değiştirilemezliği | `schema.e2e-spec.ts` › *tayyar_app cannot UPDATE, DELETE or TRUNCATE*, *even the table owner (tayyar_migrator) is stopped by the triggers*; `audit.e2e-spec.ts` (aynı transaction: commit ve rollback) | ✅ |
| A15 | Gizli değer loglanmaz | `logs.e2e-spec.ts`: parola, session/CSRF/aktivasyon/reset/PAT token'ı, TOTP secret'ı ve kurtarma kodları (18+ değer) üreten akışları loglama açıkken çalıştırır, yakalanan çıktının hiçbirini içermediğini doğrular; unit: `audit.service` gizli metadata anahtarlarını reddeder | ✅ |
| A16 | İlk `ADMIN` | `admin-create.e2e-spec.ts` (4 test: oluşturma + namespace + link + audit, aktif `ADMIN` varken ret, argüman doğrulama, kullanım mesajı) | ✅ |
| A17 | Mevcut testler | Faz 1 testlerinin tamamı (`app`, `db-roles`, forbidden-API, health bileşeni) değişmeden geçiyor; CI yeşil (§5) | ✅ |

## 3. Mutasyon kontrolleri

Testlerin gerçekten koruduğunu görmek için güvenlik kontrolleri kasıtlı olarak bozuldu; kontrol sonrası kod geri alındı ve tüm testler yeniden geçti.

| Bozulan kontrol | Kırılan testler |
|---|---|
| API: CSRF token kontrolü ve TOTP `last_used_step` koşulu kaldırıldı | 4 (CSRF ve replay testleri) |
| API: parola log'a yazıldı | A15 |
| Web: mutasyonlarda `X-CSRF-Token` gönderilmedi | 3 |
| Web: `?next=` açık yönlendirme koruması kaldırıldı | 6 |
| Web: ADMIN'e MFA kapatma formu gösterildi | 1 |

## 4. Tarayıcı duman testi (P2-15, P2-16)

`apps/web/scripts/ui-smoke.mjs`, üretim derlemesi (`next start`) ve çalışan API üzerinde gerçek Chrome'u (DevTools Protocol) sürer. Adımlar:

1. Oturumsuz korumalı sayfa → `/login?next=…`
2. Yanlış parola → genel hata, parola alanı temizlenir
3. MFA'sız `ADMIN` girişi → `MFA_ENROLLMENT`; `/admin/users` → `/mfa-setup`
4. QR kodu (tarayıcıda üretilen `data:` PNG) görünür; yanlış kod reddedilir; doğru TOTP ile 10 kurtarma kodu; "kaydettim" onayı olmadan devam edilemez
5. `ADMIN` kullanıcı oluşturur; aktivasyon bağlantısı bir kez gösterilir; arama ile kullanıcı listelenir
6. Çıkış sonrası korumalı sayfa → `/login`
7. Aktivasyon bağlantısı: token URL'den silinir, parola politikası anlık gösterilir, parola belirlenir
8. Aynı bağlantının tekrar kullanımı reddedilir
9. Yeni `USER` girişi → `next` korunur; PAT oluşturulur ve bir kez gösterilir; oturum listesi
10. `USER` `/admin/users` → yönlendirilir (API de `403` döner)
11. `localStorage`, `sessionStorage` boş; session cookie'si JS'ten okunamaz (`HttpOnly`)
12. Negatif: sayfaya enjekte edilen satır içi `onerror` işleyicisi **çalışmaz**, CSP ihlali olarak raporlanır
13. Akış boyunca **0 CSP ihlali** ve beklenmeyen konsol hatası yok

Bu test, iki gerçek hatayı yakaladı ve düzeltildi: login formunda `await` sonrası `event.currentTarget` `null` olduğu için parola alanı temizlenmiyordu; aynı sekmede ikinci bir bağlantı yapıştırıldığında (yalnızca `#fragment` değiştiği için) parola formu yenilenmiyordu. Ayrıca kullanıcı listesinin sayfalama denetimi olmadığı görüldü ve eklendi.

CSP başlık kontrolü (üretim derlemesi): 8 sayfanın hepsinde tüm `<script>` ve `<style>` etiketleri istek nonce'unu taşıyor, her yanıtta farklı nonce, satır içi `style=` yok. Next.js'in hazır 404 sayfası satır içi stil kullandığı için kendi `not-found` ve `global-error` sayfalarımız eklendi.

Duman testi CI'da çalışmaz (Chrome ve çalışan API gerektirir); hedef veritabanında kullanıcı oluşturur, yalnızca geliştirme veritabanına karşı çalıştırılmalıdır.

## 5. CI

GitHub Actions (`.github/workflows/ci.yml`): lint, typecheck, şema drift kontrolü, unit testler, PostgreSQL servisine karşı e2e, build, Docker imajları (non-root kontrolü), gitleaks. Son çalıştırma (run 47160832368, commit `d66d3e8`): **üç iş de başarılı** (lint/typecheck/test/build, Docker imajları, gitleaks). Bir önceki çalıştırmada gitleaks'in bulduğu sorun §6'da.

## 6. Bilinen sınırlamalar ve sonraki fazlara kalanlar

| Konu | Durum |
|---|---|
| Askıya alınan kullanıcının SSH anahtarları | SSH erişimi Faz 5'te geliyor. Askıya alma durumu (`users.status`) SSH yetkilendirmesinin kontrol edeceği tek kaynak olarak tasarlandı; testi Faz 5'te. |
| Yaygın parola listesi | Kodda gömülü kısa liste; büyük çevrimdışı liste Faz 9 (SECURITY §5.1). |
| Argon2 süresi | Geliştirme Mac'inde ~76 ms (hedef 250–500 ms). Parametreler belgelendiği gibi bırakıldı; üretim sunucusunda ölçülüp ayarlanacak. |
| `Secure` cookie ve düz HTTP | Chrome ve Firefox `127.0.0.1`/`localhost`'u güvenli bağlam sayar. Safari düz HTTP'de `Secure` cookie'yi kabul etmeyebilir; üretimde TLS zorunlu (Faz 10). |
| PAT repo kapsamları | `repository:read/write` Git HTTPS ile Faz 5'te. |
| Test verisi | E2E testleri geliştirme veritabanında rastgele kullanıcılar oluşturur; audit kayıtlarının yabancı anahtarları ve append-only kuralı nedeniyle silinmez. |
| Q2 yorumu | Kimlik kaynağı yerel kullanıcılar (ADR-036); LDAP/SSO yeni ADR gerektirir. |
| Web sayfaları önbelleğe alınmaz | Nonce CSP için bilinçli tercih (ADR-037). |
| gitleaks bulgusu (774d48a) | Bir web test fixture'ına, yerel duman testinden kopyalanmış gerçek bir aktivasyon token'ı girmişti (geliştirme veritabanı, tek kullanımlık test hesabı). CI'daki gitleaks taraması yakaladı. Token iptal edildi, hesap askıya alındı, fixture sahte değerle değiştirildi, geçmişteki bulgu gerekçesiyle `.gitleaksignore`'a yazıldı. Geçmiş yeniden yazılmadı (force push ürün sahibinin onayını gerektirir). |
