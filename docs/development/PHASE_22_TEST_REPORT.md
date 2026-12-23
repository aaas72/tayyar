# Faz 22 Test Raporu: Bağımlılık güvenlik uyarıları

> **Tarih:** 2026-12-14 · **Kapsam:** P22-01 – P22-10 ([plan](PHASE_22_IMPLEMENTATION_PLAN.md), [ADR-074](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-074), GitHub issue #18) · **Durum:** Ürün sahibi onayladı (2026-12-14: "tamam başla onay veriyorum")

## 1. Özet

Repoların varsayılan dalındaki lock dosyaları bilinen güvenlik açıklarıyla karşılaştırılıyor. Açıklı paket sürümleri repo sayfasındaki "Güvenlik" sekmesinde uyarı olarak görünüyor. Açık verisi (OSV) yerel PostgreSQL'de duruyor; repoların paket listesi hiçbir zaman dışarı gitmiyor.

- **Açık verisi (OSV):**
  - Ekosistem başına tek arşiv: `npm/all.zip`, `PyPI/all.zip`.
  - Üç yol, aynı içe aktarma:
    - **Yönetim kartı:** ADMIN dosyayı yüklüyor (en çok 512 MiB). İçe aktarma arka planda; kart bitene kadar kendini yeniliyor.
    - **Günlük indirme:** `ADVISORY_SYNC_ENABLED=true` ise (varsayılan kapalı). Yalnızca GET; değişmediyse (ETag) indirilmiyor. Kartta "Şimdi güncelle".
    - **Komut:** `pnpm advisories:import <npm|PyPI> <dosya>` (sunucuda `dc run … api node dist/cli/advisories-import.js`).
  - İçe aktarma tek transaction: ekosistemin eski kayıtları siliniyor, arşiv girdi girdi okunup 1 000'lik gruplarla yazılıyor.
    - Bozuk arşiv ya da başka ekosisteme ait arşiv reddediliyor; eski veri olduğu gibi kalıyor, neden kartta "Son deneme" satırında.
    - Aynı anda tek içe aktarma (PostgreSQL advisory lock; API ve komut birlikte).
  - Geri çekilmiş (`withdrawn`) kayıtlar ve bu ekosistemde paketi olmayan kayıtlar alınmıyor. `GIT` aralıkları yok sayılıyor.
  - Veri değişince tüm repoların kayıtlı paketleri yeniden eşleniyor; Git okunmuyor.
- **Zip okuyucu (kendimizin, bağımlılık yok):**
  - Merkezi dizin, Zip64, `stored` ve `deflate`; CRC denetimi.
  - Sınırlar: 500 000 girdi, girdi başına açılmış 1 MiB (aşan girdi atlanıyor), toplam 4 GiB, sıkıştırma oranı 1 000, merkezi dizin 128 MiB.
  - Şifreli girdi ve diğer yöntemler reddediliyor. Dosyalar diske açılmıyor.
- **Lock dosyaları:**
  - npm: `package-lock.json` / `npm-shrinkwrap.json` (v1–v3), `pnpm-lock.yaml` (v5–v9), `yarn.lock` (v1 ve Berry).
  - Python: `requirements*.txt` (yalnızca `ad==sürüm`), `poetry.lock`.
  - Yalnızca kesin sürümler; takma adlar (`npm:`) gerçek paket adıyla. `git+`, `file:`, `link:`, `workspace:`, `patch:` atlanıyor.
  - Her derinlikte aranıyor; `node_modules/` ve `vendor/` altı atlanıyor.
  - Sınırlar: dosya başına 20 MiB ve 50 000 paket, repo başına 100 dosya. Okunamayan dosya sekmede nedeniyle listeleniyor.
  - Ayrıştırıcılar YAML/TOML kütüphanesi kullanmıyor ve hiç exception atmıyor.
- **Sürümler (`@tayyar/shared`):**
  - SemVer 2.0 (ön sürüm dahil) ve PEP 440 (epoch, ön/son/geliştirme sürümü, yerel etiket).
  - OSV olayları: `introduced`, `fixed`, `last_affected`, `limit`; sürüm listesi.
  - Düzelten sürüm: etkilenen en yüksek sürümü düzelten değer.
- **Önem:**
  - Önce GHSA notu, yoksa CVSS v3 temel puanı (9.0+ kritik, 7.0+ yüksek, 4.0+ orta, üstü düşük), hiçbiri yoksa "bilinmiyor".
  - `MAL-…` kayıtları kritik ve "Zararlı paket" etiketiyle.
- **Tarama:**
  - Varsayılan dala push (web commit ve merge dahil), repo oluşturma (içerikle) ve varsayılan dal değişimi repoyu kuyruğa alıyor.
  - Kuyruk kod aramasıyla aynı desende: `FOR UPDATE SKIP LOCKED`, kira, 10 dakikada bir eksik ya da eski taramalar.
  - `DEPENDENCY_SCAN_ENABLED=false` taramayı kapatıyor.
- **Uyarı yaşam döngüsü:** (repo, açık, paket, dosya) başına tek uyarı.
  - Açık → düzeldi: paket güncellendi ya da kaldırıldı.
  - Düzeldi → açık: açıklı sürüme dönüldü; yeniden bildiriliyor.
  - Açık → kapatıldı: gerekçe zorunlu (`not_used`, `risk_accepted`, `false_positive`, `no_fix`), not isteğe bağlı (en çok 500). Yeniden taramada kapalı kalıyor.
  - Kapatıldı → açık: "Yeniden aç".
- **Yetki:**
  - Görmek: `repository.read` (okuyamayan `404`).
  - Kapatma ve yeniden açma: yeni `security_alert.manage` izni, BAKIMCI ve üstü; arşivlenmiş repoda kapalı.
  - Veri durumu, yükleme, indirme: ADMIN. Tüm repoların özeti: ADMIN ve AUDITOR.
- **Bildirim:**
  - Bir taramada yeni açılan yüksek ve kritik uyarılar tek bildirimde, repoda bu izni olan etkin kullanıcılara (sahip, BAKIMCI).
  - Zil ve, tercih açıksa, e-posta: "[repo] n yeni güvenlik uyarısı", paket adları ve bağlantı; açık metni yok.
  - Orta, düşük ve bilinmeyen önemde bildirim yok; aynı uyarı yeniden bildirilmiyor.
- **Audit:**
  - `security_advisories.imported`: ekosistem, kaynak, kayıt ve atlanan sayısı.
  - `security_alert.dismissed`: repo, açık kimliği, paket, gerekçe; not metni yok.
  - `security_alert.reopened`: repo, açık kimliği, paket.
- **Arayüz:**
  - Repo menüsünde "Güvenlik" ve açık uyarı sayısı (yalnızca uyarı varsa).
  - Sekme: Açık / Kapatıldı / Düzeldi süzgeci (sayılarla), önem süzgeci, son tarama ve commit'i, okunamayan dosyalar.
  - Satır: önem, "Zararlı paket", paket, mevcut sürüm → düzelten sürüm (yoksa "düzeltme yok"), özet, kimlikler (osv.dev bağlantısı yalnızca kimlik biçimindeki değerlere), dosya yolu, ilk görülme.
  - Kapatma formu satırın altında açılıyor (gerekçe ve not).
  - Veri hiç yüklenmemişse ya da 7 günden eskiyse sekmede uyarı.
  - Yönetim → Genel bakış: "Güvenlik açığı veritabanı" kartı (ekosistem başına son güncelleme, kaynak, kayıt, son hata; yükleme; çevrimiçi ise "Şimdi güncelle") ve "Bağımlılık uyarıları" özet kartı.
  - Paket adı, özet ve not her yerde yalnızca metin.
- **Modül:**
  - Yeni `SecurityAlerts` modülü.
  - Tetikleyici (`DependencyScanCoreModule`) RefUpdates ve repo yaşam döngüsünün altında; yalnızca yapılandırmaya bağlı. Döngü yok.
- **Veritabanı:**
  - Tek migration: `security_advisories`, `security_advisory_packages`, `advisory_sources`, `repository_dependencies`, `dependency_scan_repos`, `security_alerts`.
  - CHECK'ler ve `notifications.type` CHECK'ine `repository.security_alert`.
- **Nginx:** yalnızca yükleme ucunda 512 MiB gövde, istek tamponu kapalı, 600 sn zaman aşımı.
- **Belgeler:** DATABASE_DESIGN §2.10, SYSTEM_ARCHITECTURE (modül tablosu, §7.7), SECURITY_ARCHITECTURE (izin tablosu, bağımlılık uyarıları), RUNBOOK §7, `.env.example`.

Yeni npm bağımlılığı yok.

| Paket | Test | Sonuç |
|---|---|---|
| `packages/shared` (Faz 22: sürüm ve aralık tabloları 12 test) | 419 | ✅ 419/419 |
| `apps/api` unit (Faz 22: lock dosyaları 9, zip 6, OSV eşleme 5, ortam 1; rol matrisi ve yönetim uçları listesi güncellendi) | 664 | ✅ 664/664 |
| `apps/api` e2e (gerçek PostgreSQL ve `git`; Faz 22: `security-alerts` 9 test) | 749 | ✅ 747/747, 2 atlandı (68 dosya); içe aktarma düzeltmesinden önce ve sonra |
| `apps/runner` | 44 | ✅ 39/39, 5 atlandı (Docker'sız) |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `apps/web` (Faz 22: Güvenlik sekmesi 6, yönetim kartları 3; menü testi güncellendi) | 466 | ✅ 466/466 |
| `pnpm lint`, `typecheck`, yasak API denetimi | – | ✅ temiz |
| Tarayıcı duman testi (geliştirme, Chrome; Faz 22 adımı eklendi) | 50 adım | ✅ 50/50, CSP ihlali 0; düzeltmeden önce ve sonra |
| Tarayıcı duman testi (HTTPS staging) | 51 adım | ✅ 51/51, CSP ihlali 0; düzeltmeden önce ve sonra |
| `pnpm db:drift`, `pnpm build`, Nginx `nginx -t` | – | ✅ fark yok, derleme temiz, yapılandırma geçerli |
| gitleaks | – | ✅ bulgu yok |
| Gerçek OSV arşivleri (§4) | 2 arşiv | ✅ içe aktarıldı |

## 2. Çıkış kriterleri

| # | Kriter | Kanıt |
|---|---|---|
| V1 | Sürüm karşılaştırması ve OSV aralık değerlendirmesi tablo testleriyle doğru (SemVer, PEP 440) | Shared: SemVer sıralaması (ön sürüm, build metadata yok sayılır), PEP 440 (epoch, `a/b/rc`, `post`, `dev`, yerel etiket, normalizasyon), `introduced: 0`, `fixed`, `last_affected`, `limit`, çoklu aralık, sürüm listesi, düzelten sürüm, CVSS v3 örnekleri, önem sırası, `MAL-`. 12 test |
| V2 | Beş lock dosyası biçimi ayrıştırılıyor; bozuk, kötü niyetli ya da aşırı büyük dosya çökertmiyor (boyut sınırı, süre sınırı), atlanan dosya nedeniyle görünüyor | API unit: her biçim ve sürümü gerçekçi örneklerle (pnpm v5 `ad/sürüm_eş`, v6 boş satırlar, v9 tırnaklı anahtarlar; yarn Berry `git+https` atlanır; `npm:` takma adlar; PEP 503 adları), bozuk ve ikili girdi `invalid`, 50 000 paket sınırı, 5 000 derinlikte v1 dosyası yığın taşmadan, büyük girdide doğrusal süre. e2e: `node_modules/` altı atlandı, bozuk `yarn.lock` sekmede nedeniyle. Web: okunamayan dosya listesi |
| V3 | Bilinen açıklı bir sürüm (test arşivi) uyarı üretiyor, düzeltilmiş sürüm üretmiyor; paket güncellenince uyarı "düzeldi" oluyor | e2e: `4.17.15` kritik uyarı (düzelten `4.17.21`), `fixed: 4.17.12` olan ikinci kayıt uyarı üretmedi, geri çekilmiş kayıt alınmadı; requirements'taki sabitleme yüksek uyarı, `>=` satırı yok sayıldı. `4.17.21`'e güncellemede "düzeldi" ve `fixedAt`; geri dönüşte yeniden açık ve ikinci bildirim. Duman testi: push'tan sonra kritik uyarı (`1.4.0 → 2.0.0`) |
| V4 | Açık verisi internetsiz ortamda dosyadan yüklenebiliyor; bozuk ya da zip bombası arşiv reddediliyor ve eski veri bozulmuyor | e2e: ADMIN yüklemesi `202`, iki kayıt; bozuk arşiv "Dosya bir ZIP arşivi değil.", kayıt sayısı aynı; npm arşivi PyPI olarak "açık kaydı yok". Unit: zip bombası (oran ve boyut), yalan söyleyen boyut, CRC hatası, şifreli girdi, Zip64. Komut satırı ve gerçek arşivler (§4). Duman testi: kartta yükleme |
| V5 | Çevrimiçi eşitleme yalnızca genel arşivleri indiriyor, değişmemişse indirmiyor; isteklerde repo, paket ya da kullanıcı bilgisi yok | e2e (yerel test sunucusu): yalnızca `GET /npm/all.zip` ve `GET /PyPI/all.zip`, sorgu dizesi, çerez ya da `Authorization` yok; ikinci çalıştırmada `If-None-Match` ve `304`, içe aktarma yok, yalnızca deneme zamanı güncellendi; sunucuda olmayan PyPI `404` olarak kaydedildi, yüklenmiş veri kaldı. Unit: `http(s)` dışı adres yapılandırmada reddedildi |
| V6 | Veri güncellenince var olan repolarda yeni uyarılar oluşuyor (yeniden git okuması olmadan) | e2e: yeni arşivdeki `minimist` kaydı repo yeniden taranmadan orta önemli uyarı üretti (düzelten `1.2.6`) |
| V7 | Uyarılar yalnızca repoyu okuyabilene görünüyor (`404`); kapatma BAKIMCI+ (`403`), gerekçe zorunlu, yeniden açılabiliyor; audit kaydında not metni yok | e2e: yabancı `404`; REPORTER ve DEVELOPER okur ama `canManage: false`, DEVELOPER kapatamaz `403`; geçersiz gerekçe ve 501 karakterlik not `400`; kapatma, ikinci kapatma `409`, yeniden taramada kapalı kalma, yeniden açma ve ikinci açma `409`; audit metadata'sı tam olarak repo, açık, paket, gerekçe. Unit: rol matrisi. Duman testi: arayüzden kapatma (not metin olarak), yeniden açma, audit'te not yok |
| V8 | Yeni yüksek/kritik uyarıda BAKIMCI+ bildirim alıyor (zil, e-posta tercihine göre); orta/düşükte ve yeniden taramada bildirim yok | e2e: sahibe tek bildirim (iki yeni uyarı, `number: 2`), DEVELOPER'a yok; yeniden taramada yeni bildirim yok; orta önemli yeni uyarıda bildirim yok; listede `subject.kind: security`. Web: bildirim bağlantısı Güvenlik sekmesine. Duman testi: zil listesinde bildirim |
| V9 | Yönetim panelinde veri durumu ve tüm repoların özeti; yalnızca ADMIN (özet AUDITOR da) | e2e: veri ucu DEVELOPER ve AUDITOR `403`; özet AUDITOR ve ADMIN `200`, DEVELOPER `403`. Unit: yönetim uçları listesi (rol, PAT yok). Web: kart (eksik/eski/hata rozeti, yükleme ham gövdeyle, reddin nedeni), AUDITOR'a yalnızca özet. Duman testi: iki kart |
| V10 | Duman testinde arşiv yükleme, uyarı, kapatma akışı; 0 CSP ihlali | Geliştirmede 50/50, HTTPS staging'de 51/51; CSP ihlali 0 |

## 3. Duman testi adımları

ADMIN repo sahibi.

1. Betik tek kayıtlı küçük bir OSV arşivi üretti: uydurma bir npm paketi, `0`'dan `2.0.0`'a kadar açıklı, kritik, özeti `<img src=x onerror=…>` içeriyor.
2. Yönetim → Genel bakış → "Güvenlik açığı veritabanı": ekosistem npm, dosya seçildi, "Yükle ve içe aktar". Kartta "arka planda sürüyor"; birkaç saniyede kaynak "yükleme", kayıt 1.
3. Yeni repo; `package-lock.json` içinde paketin `1.4.0` sürümü git ile push edildi. Uyarı birkaç saniyede açıldı.
4. "Güvenlik" sekmesi: "Kritik", paket, `1.4.0 → 2.0.0`, özet metin olarak (görüntü yok, betik çalışmadı), osv.dev bağlantısı, menüde sayı 1. Zil listesinde güvenlik bildirimi.
5. "Kapat": gerekçe "Risk kabul edildi", not `<b>not metin</b>`. "Açık uyarı yok."; "Kapatıldı" süzgecinde gerekçe ve not metin olarak. "Yeniden aç" ile tekrar açık.
6. Audit'te `security_alert.dismissed` (gerekçeyle, notsuz) ve `security_alert.reopened`.
7. Genel bakıştaki "Bağımlılık uyarıları" kartında repo, Güvenlik sekmesine bağlantıyla.

Ekran görüntüleri (açık ve koyu tema) kontrol edildi: sekme, sayaç, satır ve süzgeçler düzgün görünüyor.

## 4. Gerçek OSV arşivleri

Test arşivleri küçük ve yapay. Gerçek verinin biçimi ve boyutu için iki genel arşiv (yalnızca GET, 2026-12-14) geliştirme veritabanına komut satırıyla içe aktarıldı:

| Arşiv | Boyut | Kayıt (paket satırı) | Süre | Bellek |
|---|---|---|---|---|
| `PyPI/all.zip` | 38,7 MB | 26 620 | 10,5 sn (derleme dahil) | – |
| `npm/all.zip`, ilk sürüm (Prisma `createMany`) | 224,3 MB | 233 623 (236 798) | 34,6 sn | tepe heap 1 090 MB, RSS 1,2 GB; 256 MB heap sınırıyla bellek yetmedi |
| `npm/all.zip`, düzeltilmiş (`jsonb_to_recordset`) | 224,3 MB | 233 623 (236 798) | 16 sn | tepe heap 333 MB; 192 MB heap sınırıyla da geçti (tepe 125 MB, RSS 380 MB) |

- Yalnızca ayrıştırma (veritabanısız) tepe 123 MB heap kullanıyor; bellek veritabanı yazma katmanında tutuluyordu. Prisma'nın `createMany` çağrıları transaction bitene kadar ~1 GB heap'te kalıyordu. API'nin bellek sınırı 2 GB olduğu için bu kabul edilemezdi.
- Düzeltme: her grup tek bir JSON parametresiyle `INSERT … SELECT FROM jsonb_to_recordset(…)` ile yazılıyor (parametreli `$executeRaw`, ham SQL birleştirme yok). Kayıt ve paket satırı sayıları ayrıştırmanın saydığıyla aynı; aralıklar, takma adlar ve tarihler doğru saklanıyor.
- Düzeltmeden sonra kapı, `security-alerts` e2e, tam e2e ve iki duman testi yeniden koşuldu (§1 tablosundaki sayılar bu koşuların).
- Paket listesi dışarı gitmedi: indirme düz GET, istekte yalnızca arşiv yolu vardı.

## 5. Başarısız koşular

- **Kapı, ilk koşu:** web lint'i iki hata verdi: Güvenlik sekmesinde render sırasında `Date.now()` (React saflık kuralı) ve kaçışsız `'`. Verinin eskiliği artık API'de hesaplanıyor (`database[].stale`).
- **Kapı, ikinci koşu:** ortam varsayılanları testi yeni üç değişkeni beklemiyordu; test güncellendi ve `ADVISORY_SOURCE_URL` doğrulaması için bir test eklendi.
- **e2e, geliştirme sırasında:** kapatma isteğinin `reason` alanı izin denetiminde ADMIN geçersiz kılma gerekçesiyle çakıştı (`400 reason_not_applicable`). Alan `dismissedReason` oldu.
- **Gerçek npm arşivinde bellek:** ilk sürüm 1,2 GB'a çıktı (§4). İçe aktarma yazımı değiştirildi; ölçüm ve testler yeniden yapıldı.
- **Komut satırı:** `pnpm --dir <depo> advisories:import … all.zip` başka bir dizinden çalıştırılınca göreli yol bulunamadı (çıkış 2). Göreli yol depo köküne göre; kılavuzda yazıyor, mutlak yol her yerden çalışıyor.
- Tam e2e, geliştirme ve staging duman testleri her iki turda da (içe aktarma düzeltmesinden önce ve sonra) ilk denemede geçti.

Smoke veritabanına (`tayyar_smoke`) Faz 22 migration'ı uygulandı. Sonra geliştirme yığını normal hâline döndürüldü. Staging'de dağıtımdaki `migrate` servisi migration'ı uyguladı.

## 6. Bilinen sınırlar ve bulgular

- **Staging'in npm açık verisi duman testi arşivi.** Duman testi npm verisini tek kayıtlı arşivle değiştiriyor. Staging'de gerçek uyarı görmek için gerçek arşiv yüklenmeli.
- **CVSS v4 hesaplanmıyor.** GHSA notu olmayan, yalnızca CVSS v4 vektörü olan kayıtlar "bilinmiyor" görünür.
- **Yalnızca varsayılan dal ve lock dosyası.** Yalnızca `package.json` olan repolar taranmıyor; sekme "lock dosyası yok" diyor. Diğer dallar ve PR'lar taranmıyor.
- **Geliştirme bağımlılıkları ayrılmıyor.** Lock dosyasındaki her paket aynı şekilde eşleniyor (GitHub da çoğu biçimde ayırmıyor).
- **Otomatik güncelleme PR'ı yok** (ADR-074 kapsam dışı).
- **İçe aktarma sırasında süreç tek.** İçe aktarma durumu (`busy`) API süreci içinde tutuluyor; komut satırı ile API aynı anda denerse veritabanı kilidi ikincisini "başka bir içe aktarma sürüyor" ile reddediyor.
- **Önceden var olan bulgu (düzeltilmedi, Faz 19'dan):** PR yorumu e-posta alıcıları okuma yetkisine göre süzülmüyor ([PROJECT_STATUS](../PROJECT_STATUS.md) "Açık konular").
