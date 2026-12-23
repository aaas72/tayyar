# İşletim Kılavuzu (Runbook): Yedek, Geri Yükleme, Uzlaştırma, E-posta

Faz 9'da gelen bakım işlerinin nasıl yapılacağı. Kararların gerekçesi [ADR-048](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-048) (e-posta), [ADR-049](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-049) (audit zinciri) ve [ADR-050](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-050) (yedek). Güvenlik olayları ve secret rotasyonu: [security/](../security/README.md).

Üretimde (Faz 10) bakım komutları compose'un `ops` profilindeki hazır servislerdir ve secret'ları kendileri bağlar: `dc run --rm -T backup`, `dc run --rm -T restore <ad>`, `dc run --rm reconcile`, `dc run --rm mfa-rekey`; kurulum, güncelleme ve secret rotasyonu [INSTALL.md](INSTALL.md), felaket kurtarma [DISASTER_RECOVERY.md](DISASTER_RECOVERY.md). Aşağıdaki `docker compose run … -v …` örnekleri Faz 9'daki geliştirme yığını içindir; davranış ve çıktılar aynıdır.

## Genel kurallar

- Komutlar kabuksuz çalışır; parolalar argv'de değil, dosyada veya ortam değişkenindedir. Komut çıktılarında secret yazılmaz; çıktıları paylaşmak güvenlidir.
- Secret dosyaları (`BACKUP_ENCRYPTION_KEY_FILE`, `BACKUP_DATABASE_URL_FILE`, `SMTP_PASSWORD_FILE`) `0600` izinle durur ve Git'e girmez.
- Her komutun sonucu `maintenance_runs` tablosuna yazılır; yönetim panelindeki **Genel bakış** ve **Bakım** sayfaları son çalıştırmaları gösterir.

## 1. Yedek

### Ayarlar (yalnızca bakım komutları okur, API okumaz)

| Değişken | Anlamı |
|---|---|
| `BACKUP_DIR` | Yedeklerin yazıldığı dizin (mutlak yol). Her yedek bir alt dizindir: `db.dump.enc`, `repos/<id>.bundle.enc`, `manifest.json`. |
| `BACKUP_ENCRYPTION_KEY_FILE` | 32 rastgele bayt, base64. Değeri ortam değişkeni olarak verilemez, yalnızca dosya. |
| `BACKUP_DATABASE_URL` veya `BACKUP_DATABASE_URL_FILE` | Şema sahibi (`tayyar_migrator`) bağlantısı. Verilmezse `MIGRATION_DATABASE_URL`. |
| `BACKUP_RETENTION_DAYS` | Varsayılan 90 (31–3650). Daha eski yedek dizinleri komut sonunda silinir. |
| `BACKUP_FREEZE_GRACE_SECONDS` | Dondurmadan sonra süren yazmaların bitmesi için bekleme, varsayılan 5. |
| `PG_DUMP_COMMAND`, `PG_RESTORE_COMMAND` | JSON argv dizisi, ilk eleman mutlak yol. Varsayılan `/usr/bin/pg_dump`, `/usr/bin/pg_restore` (API imajında PostgreSQL 18 istemcisi var). |

Anahtarı bir kez oluşturun ve **sunucunun dışında da** saklayın; anahtar olmadan hiçbir yedek açılamaz:

```bash
umask 077
openssl rand -base64 32 > /etc/tayyar/secrets/backup_key
```

### Docker yığınında çalıştırma

API imajı yedek komutunu içerir. Yedek dizini ve secret dosyaları `docker compose run` ile bağlanır; çalışan `api` konteyneri ve `git_storage` volume'ü aynen kalır:

```bash
docker compose run --rm --no-deps -T \
  -v /var/backups/tayyar:/backups \
  -v /etc/tayyar/secrets:/run/secrets/tayyar:ro \
  -e BACKUP_DIR=/backups \
  -e BACKUP_ENCRYPTION_KEY_FILE=/run/secrets/tayyar/backup_key \
  -e BACKUP_DATABASE_URL_FILE=/run/secrets/tayyar/backup_database_url \
  api node dist/cli/backup.js
```

`backup_database_url` dosyasında `postgresql://tayyar_migrator:<parola>@postgres:5432/<veritabanı>` yazar. Konteyner kullanıcısı (`10001`) yedek dizinine yazabilmeli ve secret dosyalarını okuyabilmelidir.

Geliştirmede: `.env`'e `BACKUP_DIR` ve `BACKUP_ENCRYPTION_KEY_FILE` ekleyip `pnpm backup`. Yerel `pg_dump` 18 yoksa konteynerdekini kullanın: `PG_DUMP_COMMAND=["/usr/local/bin/docker","exec","-i","-e","PGUSER","-e","PGPASSWORD","-e","PGDATABASE","tayyar-postgres-1","pg_dump"]` (docker'ın mutlak yolu sisteme göre değişir; `which docker`).

### Ne olur

1. Yazma dondurma açılır, `BACKUP_FREEZE_GRACE_SECONDS` beklenir. Bu sırada push'lar ve web'deki yazmalar `503` alır ("bakım"), okuma sürer.
2. `pg_dump` ile tek tutarlı veritabanı dökümü, her repo için `git bundle` (çöp kutusundakiler dahil).
3. Dondurma kalkar; hata olsa da kalkar. Süre çıktıda ve manifestte yazar (Faz 9 yığın denemesinde 5 repo ile 5,1 sn).
4. Dosyalar AES-256-GCM ile şifrelenir, manifest imzalanır, saklama süresi dolanlar silinir.

Örnek çıktı:

```
backup: write freeze on; waiting 5 s for running writes
backup: database dumped (124277 bytes)
backup: write freeze off after 5.1 s
backup: backup 2026-12-07T17-34-14-426Z done: 5 repositories, 132279 bytes before encryption
```

### Zamanlama

Sıklık ürün sahibi tarafından henüz belirlenmedi (RPO/RTO ertelendi, ADR-050 §1). Örnek systemd zamanlayıcısı (günde bir, gece):

```ini
# /etc/systemd/system/tayyar-backup.service
[Service]
Type=oneshot
WorkingDirectory=/opt/tayyar
ExecStart=/usr/bin/docker compose run --rm --no-deps -T -v /var/backups/tayyar:/backups -v /etc/tayyar/secrets:/run/secrets/tayyar:ro -e BACKUP_DIR=/backups -e BACKUP_ENCRYPTION_KEY_FILE=/run/secrets/tayyar/backup_key -e BACKUP_DATABASE_URL_FILE=/run/secrets/tayyar/backup_database_url api node dist/cli/backup.js

# /etc/systemd/system/tayyar-backup.timer
[Timer]
OnCalendar=*-*-* 03:15
Persistent=true
[Install]
WantedBy=timers.target
```

`BACKUP_DIR`'in sunucu dışına kopyalanması (3-2-1, değiştirilemez kopya) sunucu yedeğinin işidir.

### Hata olursa

- Çıkış kodu 0 değilse yönetim panelinde yedek kartı kırmızıdır; hata Türkçe ve teknik metin parantez içinde görünür.
- "a write freeze is already in place": başka bir yedek veya geri yükleme sürüyor ya da yarıda kaldı. Başka bir bakım komutunun çalışmadığından emin olun, sonra `GIT_STORAGE_ROOT/write-freeze` dosyasını silin (yazmalar o zamana kadar `503` alır).
- Yarım kalan yedek dizini komut tarafından silinir; eski yedekler etkilenmez.

## 2. Geri yükleme

Yalnızca **boş** bir veritabanına ve **boş** bir Git storage'a yapılır; dolu hedef hiçbir şey değiştirilmeden reddedilir. Önce manifest imzası ve tüm dosyaların özetleri doğrulanır, sonra hedef kontrol edilir.

1. API'yi durdurun: `docker compose stop api git-ssh`.
2. Boş veritabanını süper kullanıcıyla hazırlayın (`01-roles.sql` ile aynı yetkiler):

   ```sql
   CREATE DATABASE "tayyar_yeni" OWNER tayyar_migrator;
   \c tayyar_yeni
   REVOKE ALL ON DATABASE "tayyar_yeni" FROM PUBLIC;
   GRANT CONNECT ON DATABASE "tayyar_yeni" TO tayyar_app;
   REVOKE CREATE ON SCHEMA public FROM PUBLIC;
   ALTER SCHEMA public OWNER TO tayyar_migrator;
   GRANT USAGE ON SCHEMA public TO tayyar_app;
   ```

3. Boş bir storage hazırlayın: yeni bir Docker volume (sahibi `10001:10001`, mod `0700`) veya boş bir dizin.
4. Geri yükleyin. Hedef storage `GIT_STORAGE_ROOT`, hedef veritabanı `BACKUP_DATABASE_URL(_FILE)`:

   ```bash
   docker compose run --rm --no-deps -T \
     -v /var/backups/tayyar:/backups \
     -v /etc/tayyar/secrets:/run/secrets/tayyar:ro \
     -v tayyar-yeni-storage:/srv/restore -e GIT_STORAGE_ROOT=/srv/restore \
     -e BACKUP_DIR=/backups \
     -e BACKUP_ENCRYPTION_KEY_FILE=/run/secrets/tayyar/backup_key \
     -e BACKUP_DATABASE_URL_FILE=/run/secrets/tayyar/restore_database_url \
     api node dist/cli/restore.js 2026-12-07T17-34-14-426Z
   ```

   Beklenen çıktı:

   ```
   restore: backup 2026-12-07T17:34:14.426Z verified: database and 5 bundles
   restore: database restored
   restore: 5 repositories restored, 0 empty, 0 missing in the backup, fsck failures: 0
   restore: done; reconcile clean
   ```

5. Uygulamayı yeni veritabanı ve storage ile başlatın (`POSTGRES_DB` ve `git_storage` volume'ü), giriş yapıp bir repoyu klonlayarak doğrulayın. Audit kayıtları aynen gelir; geri yükleme kendisi `maintenance.restore` ve `maintenance.reconcile` olarak eklenir.

Reddedilme nedenleri: imza veya özet uyuşmuyor (dosya değişmiş, yanlış anahtar), hedef veritabanında tablo var, hedef storage'da `repositories/` veya `trash/` dolu, hedefte dondurma dosyası var. Geri yükleme sırasında hata olursa hedef storage dondurulmuş kalır; hedefi silip baştan başlayın.

## 3. Uzlaştırma

Veritabanı ile diskteki Git storage'ı karşılaştırır; diskteki ref'ler doğruluk kaynağıdır. Haftada bir API içinde, ayrıca yönetim panelindeki **Genel bakış → Uzlaştırma → Şimdi çalıştır** ile çalışır; ikisi de yalnızca **rapor** üretir.

```bash
docker compose run --rm --no-deps -T [yedekteki gibi secret bağlamaları] api node dist/cli/reconcile.js           # rapor
docker compose run --rm --no-deps -T [yedekteki gibi secret bağlamaları] api node dist/cli/reconcile.js --apply   # onarım
```

| Bulgu | `--apply` ne yapar |
|---|---|
| Veritabanında olup diskte olmayan repo | Hiçbir şey; yedekten geri yükleme gerekir |
| Diskte olup veritabanında satırı olmayan dizin | Adı repo kimliği olan ve 1 saatten eski dizini `trash/`'e taşır. Adı kimlik olmayan dizinler yalnızca raporlanır. |
| `trash/` içinde satırı olmayan dizin | Hiçbir şey: inceleyip elle silin. Uzlaştırma hiçbir şeyi silmez, bu yüzden `--apply`'dan sonraki rapor da bu dizini gösterir. |
| Açık PR'ın head objesi yok | PR ref'inden düzeltir; ref de yoksa raporlar |
| Tag'i olmayan yayınlanmış sürüm | Raporlar |
| 24 saatten eski, bitmemiş push | Raporlar |

## 4. E-posta (SMTP)

| Değişken | Anlamı |
|---|---|
| `SMTP_HOST` | Boşsa e-posta kapalıdır: "Parolamı unuttum" görünmez, bildirimler yalnızca uygulamada kalır, davet bağlantısı yöneticiye gösterilir. |
| `SMTP_PORT`, `SMTP_SECURITY` | `tls` (465), `starttls` (587, varsayılan), `none` (üretimde yalnızca localhost'a; API başka bir hostta açılmaz). Sertifika doğrulaması kapatılamaz. |
| `SMTP_USER`, `SMTP_PASSWORD_FILE` | Parola yalnızca dosyadan okunur; yanıtlarda ve günlüklerde görünmez. |
| `MAIL_FROM` | Gönderen adresi. |
| `APP_PUBLIC_URL` | E-postadaki bağlantıların kökü; yoksa `APP_ORIGINS`'in ilki. |

- **Deneme:** Yönetim → Genel bakış → E-posta kartında "Test e-postası gönder" yöneticinin kendi adresine gönderir (audit `admin.email.test`).
- **İzleme:** aynı kartta son 24 saatte gönderilen ve başarısız sayıları. Geçici hatalar 1, 5, 15 ve 30 dakika arayla 5 kez denenir; kalıcı ret (`5xx`) hemen başarısız olur. Gönderilen e-postanın gövdesi silinir.
- **Geliştirme:** `pnpm mail:up` Mailpit'i başlatır (arayüz http://127.0.0.1:8025). `.env`'de `SMTP_HOST=127.0.0.1`, `SMTP_PORT=1025`, `SMTP_SECURITY=none`, `MAIL_FROM=…`. Gerçek posta gitmez.
- **Docker yığını:** `api` servisinde SMTP değişkenleri ve SMTP'ye çıkış ağı henüz yok. Şirket relay'i ve `egress-smtp` ağı Faz 10'da eklenecek (ADR-048 §8). O zamana kadar Docker yığınında e-posta kapalıdır.

## 5. Audit zinciri

- Kayıtlar 5 dakikada bir mühürlenir, günde bir ve **Audit kayıtları → Şimdi doğrula** ile doğrulanır. "Sorun bulundu" çıkarsa ilk bozuk sıra numarası ve nedeni gösterilir: [security/](../security/README.md) olay müdahalesine geçin.
- `AUDIT_ANCHOR_FILE` ayarlı değilse panel uyarır: veritabanına tam erişimi olan biri zinciri baştan hesaplarsa bu fark edilmez. Üretimde çapa dosyası platform dışındaki, değiştirilemez bir hedefte durmalıdır (Faz 10).
- Dışa aktarma (CSV/NDJSON) en çok 100 000 satırdır ve kendisi `audit.exported` olarak kaydedilir.

## 6. Alarmlar (Faz 10, ADR-056 §7)

API 15 dakikada bir (ve açılıştan 1 dakika sonra) aşağıdaki koşullara bakar. Bir koşul başlayınca alarm açılır, bitince kapanır; her ikisi audit'e yazılır (`system.alert.opened` / `system.alert.resolved`) ve etkin tüm ADMIN'lere e-posta gider. Açık alarm kritikleşirse ve 24 saatte bir hatırlatma e-postası gelir. Liste: Yönetim → Genel bakış → Alarmlar (ADMIN, AUDITOR; `GET /api/v1/admin/alerts`).

| Alarm | Koşul | Ne yapılır |
|---|---|---|
| Disk doluluğu | Git deposu diski %80 (uyarı) / %90 veya boş alan `GIT_MIN_FREE_BYTES` altında (kritik) | Yer açın veya diski büyütün; çöp kutusu süresi dolan repoları siler |
| Yazma dondurma sürüyor | `write-freeze` dosyası 30 dakikadan eski | Yarıda kalan yedek/geri yükleme: §1 "Hata olursa" |
| Yedek | Son yedek başarısız (kritik) veya `ALERT_BACKUP_MAX_AGE_HOURS` (26) saattir başarılı yedek yok (uyarı); `0` kapatır | Timer'ı ve yedek günlüğünü kontrol edin (§1) |
| Audit zinciri | Son doğrulama tutarsızlık buldu | §5; olay olarak ele alın |
| E-posta gönderilemiyor | Son 24 saatte başarısız e-posta | §4 |
| Uzlaştırma bulguları | Son uzlaştırma bulgu raporladı veya başarısız oldu | §3 |
| Repo bütünlüğü | Son bütünlük kontrolü (`git fsck`) bozuk repo buldu (kritik) ya da tamamlanamadı (uyarı) | Yönetim → Bakım → "Bütünlük kontrolü" satırı bozuk repoların kimliklerini verir. Repoyu yedekten geri yükleyin (§2) ya da sağlam bir klondan yeniden push edin; sonra **Bütünlük kontrolü yap** ile doğrulayın, alarm temiz kontrolle kapanır ([ADR-081](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-081)) |
| CI çalıştırıcısı yok | 15 dakikadan uzun süredir sırada CI işi var ve çevrimiçi runner yok | [INSTALL §11](INSTALL.md#11-ci-çalıştırıcısı-faz-12-adr-060): `dc ps runner`, `dc logs runner` |

E-posta kapalıysa (SMTP yok) alarmlar yalnızca panelde görünür. SMTP'nin kendisi bozuksa "E-posta gönderilemiyor" alarmı da e-postayla gelemez; paneli ve konteyner günlüklerini düzenli kontrol edin.

## 7. Güvenlik açığı veritabanı (Faz 22, ADR-074)

Bağımlılık uyarıları yerel OSV verisiyle hesaplanır; veri yoksa uyarı üretilmez ve repoların "Güvenlik" sekmesi bunu söyler. Durum: Yönetim → Genel bakış → "Güvenlik açığı veritabanı" (ekosistem başına son güncelleme, kaynak, kayıt sayısı, son hata; 7 günden eskiyse "eski").

- **Sunucunun internete çıkışı varsa:** env dosyasında `ADVISORY_SYNC_ENABLED=true`. API günde bir kez `ADVISORY_SOURCE_URL` (varsayılan `https://osv-vulnerabilities.storage.googleapis.com`) altından `npm/all.zip` ve `PyPI/all.zip`'i yalnızca GET ile indirir; değişmediyse (ETag) indirmez. Güvenlik duvarında bu adrese HTTPS çıkışı açılmalıdır. İç ayna kullanılacaksa aynı dizin yapısıyla `ADVISORY_SOURCE_URL` değiştirilir. Kartta "Şimdi güncelle" hemen başlatır.
- **Çıkış yoksa:** arşivleri internete çıkabilen bir makinede indirin (`curl -fLO https://osv-vulnerabilities.storage.googleapis.com/npm/all.zip`, PyPI için aynısı) ve kartta ekosistemi seçip yükleyin (en çok 512 MiB; npm arşivi 2026-12'de ~224 MB). Ya da sunucuda:

```bash
dc run --rm --no-deps -T -v /tmp/npm-all.zip:/tmp/all.zip:ro api node dist/cli/advisories-import.js npm /tmp/all.zip
```

  Komut ekosistemin verisini tek işlemde değiştirir, ardından tüm repoları yeniden eşler; çıkış kodu reddedilince `1`. Geliştirmede: `pnpm advisories:import npm <dosya>` (göreli yol depo köküne göredir).
- **Hata olursa:** bozuk ya da yanlış ekosisteme ait arşiv reddedilir, eski veri olduğu gibi kalır; neden kartta "Son deneme" satırındadır. Aynı anda tek içe aktarma çalışır.
- **Tarama:** varsayılan dala her push repoyu kuyruğa alır; ayrıca 10 dakikada bir eksik ya da eski taramalar kuyruğa girer. `DEPENDENCY_SCAN_ENABLED=false` taramayı tamamen kapatır.
- **Yedek:** açık verisi ve paket listeleri yedeğe tablo verisiyle girer; uyarılar ve kapatma kararları da öyle. Geri yüklemeden sonra ek iş gerekmez.

## 8. Geliştirme ortamı

- `pnpm test:e2e` kendi veritabanını (`<POSTGRES_DB>_test`) kullanır; geliştirme veritabanına yazmaz (ADR-054).
- Temiz bir geliştirme kurulumuna uydurma veri: `DEMO_ADMIN_LOGIN=… DEMO_ADMIN_PASSWORD=… pnpm db:seed:demo` (boş veritabanı, MFA'sız etkin ADMIN gerekir; yani `MFA_ENFORCE=false`, bu da yalnızca üretim dışında mümkündür).
- `MFA_ENFORCE=false` üretimde API'yi açtırmaz ("cannot be false in production", ADR-052).
