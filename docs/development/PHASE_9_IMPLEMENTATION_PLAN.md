# Faz 9: Yönetim ve Güvenlik Uygulama Planı

> **Durum:** Uygulanıyor · **Tarih:** 2026-12-06 · **Onay:** ürün sahibi (Faz 8 onayı: "faz 8'i onaylıyorum"; Q4: SMTP var, ayarla bağlanır; snapshot'sız yedek; Q8 ertelendi)
> İlgili: [ADR-048](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-048) · [ADR-049](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-049) · [ADR-050](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-050) · [ADR-031](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-031) · [SECURITY_ARCHITECTURE §8, §11, §13](../architecture/SECURITY_ARCHITECTURE.md) · [DATABASE_DESIGN §3.2](../architecture/DATABASE_DESIGN.md#32-veritabanı-rolleri-adr-028)

Faz 9 platformu işletilebilir ve denetlenebilir yapar: birleşik yönetim paneli, audit arayüzü ve hash zinciriyle mühürleme, e-posta (self-servis parola sıfırlama, bildirimler), şifreli tutarlı yedek, geri yükleme ve uzlaştırma, güvenlik testleri.

## 1. Kararlar

| # | Karar | Kaynak |
|---|---|---|
| 1 | SMTP ayarla bağlanır; boşsa e-posta kapalı, davranış Faz 8 ile aynı | ADR-048 §1 |
| 2 | E-postalar outbox'tan, düz metin, sabit şablonlar; `nodemailer` | ADR-048 §2–4 |
| 3 | "Şifremi unuttum": her durumda aynı `202`, 30 dk token, hesap ve IP limitleri | ADR-048 §5 |
| 4 | Bildirim e-postaları kullanıcı ayarıyla (varsayılan açık) | ADR-048 §6 |
| 5 | Audit hash zinciri veritabanında `SECURITY DEFINER` fonksiyonla; ayrı rol yok | ADR-049 §1–2 |
| 6 | 5 dk'da bir mühür, günlük doğrulama, çapa dosyası | ADR-049 §3–5 |
| 7 | Audit dışa aktarma CSV/NDJSON, formül enjeksiyonu korumalı, audit'e yazılır | ADR-049 §6 |
| 8 | Yedek: yazma dondurma + `pg_dump` + repo başına `git bundle`, AES-256-GCM, imzalı manifest | ADR-050 §2–4 |
| 9 | Geri yükleme yalnızca boş hedefe; ardından `fsck` ve uzlaştırma | ADR-050 §6–7 |
| 10 | RPO/RTO hedefi yok (Q8 ertelendi); zamanlama sunucuda | ADR-050 §1 |

## 2. Akışlar

**Parola sıfırlama:** Giriş → "Şifremi unuttum" → `POST /auth/password/forgot {login}` → `202` → (hesap uygunsa ve limit aşılmadıysa) aynı transaction'da token (`RESET`, 30 dk) + şifreli outbox satırı + audit → gönderici e-postayı yollar → bağlantı `/setup-password#token=…` → yeni parola → tüm oturumlar iptal.

**Mühürleme:** Zamanlayıcı → advisory lock → `SELECT audit_seal(5000)` → son `{seq, hash}` çapa dosyasına eklenir. Doğrulama: `audit_verify()` + çapa satırlarının karşılaştırılması → `maintenance_runs`.

**Yedek:** `backup` → dondurma dosyası → bekleme → `pg_dump` → repo bundle'ları → dondurma kalkar → şifreleme ve özetler → imzalı manifest → saklama süresi temizliği → `maintenance_runs`.

**Geri yükleme:** `restore <dizin>` → hedef boş mu → manifest imzası → şifre çözme ve özet kontrolü → `pg_restore` → repolar bundle'dan → `git fsck --full` → uzlaştırma raporu.

## 3. API yüzeyi

| Uç | Yetki | Açıklama |
|---|---|---|
| `GET /api/v1/admin/system` | ADMIN, AUDITOR | Sürüm, sayılar (kullanıcı, proje, repo, açık PR), Git storage disk kullanımı (%80 uyarı, %90 kritik), veritabanı boyutu, yazma dondurma, son yedek / uzlaştırma / mühür / doğrulama, SMTP durumu ve son 24 saat e-posta sayıları |
| `POST /api/v1/admin/system/test-email` | ADMIN | Yöneticinin kendi adresine test e-postası (`admin.email.test`) |
| `GET /api/v1/admin/projects` | ADMIN, AUDITOR | Tüm projeler: ad, yol, üye ve repo sayısı, oluşturma; arama, sayfalama |
| `GET /api/v1/admin/audit-logs` | ADMIN, AUDITOR | Mevcut liste + `repositoryId`, `from`, `to`, `actor` (kullanıcı adı), eylem öneki filtreleri |
| `GET /api/v1/admin/audit-logs/export` | ADMIN, AUDITOR | `format=csv\|ndjson`, aynı filtreler, akış, en çok 100 000 satır, `audit.exported` |
| `GET /api/v1/admin/audit-logs/chain` | ADMIN, AUDITOR | Son mühür, mühürsüz sayı, geç gelen kayıtlar, son doğrulama |
| `POST /api/v1/admin/audit-logs/verify` | ADMIN, AUDITOR | Doğrulamayı şimdi çalıştırır (`audit.verified`) |
| `GET /api/v1/admin/maintenance-runs` | ADMIN, AUDITOR | Yedek, geri yükleme, uzlaştırma, doğrulama çalışmaları ve raporları |
| `POST /api/v1/admin/reconcile` | ADMIN | Uzlaştırmayı şimdi çalıştırır (yalnızca rapor; `trash/`'e taşıma CLI'da `--apply` ile) |
| `GET /api/v1/auth/features` | herkes | `{passwordResetByEmail: boolean}` (giriş sayfası için) |
| `POST /api/v1/auth/password/forgot` | herkes | `{login}` → her zaman `202` |
| `GET/PATCH /api/v1/user/preferences` | oturum | `{emailNotifications}` |

## 4. İş kalemleri

| ID | İş | Test |
|---|---|---|
| P9-01 | ADR-048–050, plan, SECURITY, DATABASE, yol haritası ve durum güncellemesi | – |
| P9-02 | Audit mühürleme: migration (fonksiyonlar, trigger, indeks), zamanlayıcı işi, çapa dosyası, `maintenance_runs` | e2e: mühür sırası ve hash'in bağımsız hesapla eşleşmesi; `tayyar_app` mühür kolonlarını yazamıyor; migrator ile kurcalanan satır, silinen satır, yeniden hesaplanan zincir (çapa) yakalanıyor; geç gelen kayıt |
| P9-03 | Audit arayüzü ve dışa aktarma: filtreler, CSV/NDJSON akışı, zincir durumu, doğrulama | e2e: filtreler, AUDITOR/ADMIN dışı `403`, CSV formül kaçışı, `audit.exported`; bileşen testleri (metadata düz metin, XSS) |
| P9-04 | Yönetim paneli: sistem durumu API'si ve `/admin` özet sayfası, proje listesi, menü | e2e: sayılar, disk eşikleri, yetki; bileşen testleri |
| P9-05 | E-posta altyapısı: ayarlar, `email_outbox`, gönderici iş, Mailpit, test e-postası | Unit: şablon, header temizliği, tekrar deneme takvimi; e2e: yerel SMTP sunucusuna gerçek gönderim, başarısızlıkta yeniden deneme, gövdenin silinmesi |
| P9-06 | Self-servis parola sıfırlama: API, limitler, giriş sayfası ve form | e2e: var olan/olmayan hesapta aynı yanıt, limitler, 30 dk, tek kullanım, oturum iptali, askıdaki hesap, e-posta kapalıyken `404`; bileşen testleri |
| P9-07 | Bildirim e-postaları ve kullanıcı tercihi | e2e: PR olaylarında outbox, tercih kapalıyken yok, askıdaki kullanıcıya yok; bileşen testi |
| P9-08 | Yedek komutu: dondurma, `pg_dump`, bundle'lar, şifreleme, manifest, saklama; API imajında PostgreSQL istemcisi | Unit: şifreleme (parça değişimi, kesilme, yanlış anahtar), manifest imzası; e2e: dondurma sırasında push ve web yazması `503`, dondurmanın hata durumunda da kalkması |
| P9-09 | Geri yükleme ve uzlaştırma komutları, uzlaştırma işi ve API'si | e2e: geri yükleme testi (yedek → yeni DB ve storage → `fsck` → aynı veri), uzlaştırmanın her bulgu türü, boş olmayan hedefe geri yüklemenin reddi |
| P9-10 | Büyük yaygın parola listesi (çevrimdışı) | Unit: listedeki parolalar reddediliyor, büyük/küçük harf |
| P9-11 | Güvenlik testleri: OWASP ZAP taraması (yığına karşı), CI'da bağımlılık denetimi, başlık/CSRF/XSS regresyonu | ZAP raporu: kritik ve yüksek bulgu yok; `pnpm audit --audit-level high` temiz |
| P9-12 | Yönetim arayüzü: yedek/uzlaştırma çalışmaları, e-posta durumu; Ayarlar → Bildirimler | Bileşen testleri |
| P9-13 | Tarayıcı duman testi, Docker yığını, test raporu, README ve runbook | Duman testi: şifremi unuttum → Mailpit → yeni parola; audit filtre ve dışa aktarma; yönetim özeti |

## 5. Tamamlanma kriterleri

| # | Kriter | Beklenen |
|---|---|---|
| I1 | Yönetim paneli | ADMIN ve AUDITOR sistem durumunu, projeleri, kullanıcıları, repoları, audit'i görüyor; AUDITOR değişiklik yapamıyor; diğer roller `403` |
| I2 | Audit arayüzü | Filtreler, ayrıntı, dışa aktarma çalışıyor; dışa aktarma audit'e yazılıyor; CSV formül enjeksiyonu yok |
| I3 | Mühürleme | Zincir veritabanında hesaplanıyor; `tayyar_app` mühür kolonlarını yazamıyor; kurcalanan, silinen kayıt ve yeniden hesaplanan zincir yakalanıyor |
| I4 | E-posta | SMTP ayarla açılıyor; outbox, yeniden deneme, gövde silme; düz metin; SMTP parolası loglarda ve yanıtlarda yok |
| I5 | Self-servis sıfırlama | Hesabın varlığı belli olmuyor; 30 dk, tek kullanım, limitler, oturum iptali; e-posta kapalıyken uç yok |
| I6 | Bildirim e-postaları | Tercihe uyuyor; askıdaki kullanıcıya gitmiyor; içerikte yorum metni yok |
| I7 | Yedek | Şifreli, imzalı, tutarlı; dondurma sırasında yazmalar `503`, hata durumunda dondurma kalkıyor |
| I8 | Geri yükleme testi | Yedekten yeni ortama geri yükleme sonrası `fsck` temiz, veri ve ref'ler aynı, uzlaştırma temiz (çıkış kriteri) |
| I9 | Uzlaştırma | Her bulgu türü raporlanıyor; yetim dizin `trash/`'e taşınıyor (`--apply`) |
| I10 | Güvenlik testleri | ZAP raporunda kritik ve yüksek bulgu yok; bağımlılık denetimi temiz (çıkış kriteri) |
| I11 | Web | Yeni ekranlarda 0 CSP ihlali; kullanıcı içeriği yalnızca metin |
| I12 | Mevcut testler | Faz 1–8 testleri geçer; yeni rotalar route kapsama testinde; CI yeşil |
