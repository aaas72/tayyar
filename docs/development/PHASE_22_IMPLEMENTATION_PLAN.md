# Faz 22: Bağımlılık Güvenlik Uyarıları Uygulama Planı

> **Durum:** Onaylandı (2026-12-14: "Onaylıyorum, başla"), uygulandı; test raporu [PHASE_22_TEST_REPORT](PHASE_22_TEST_REPORT.md), ürün sahibi onayladı (2026-12-14) · **Tarih:** 2026-12-14 · **Onay:** Faz 21 onayı ve "#20'deki sıradakine geç"; Q9 ("İkisini de destekle"), gösterim ("Ayrı Güvenlik sekmesi"), bildirim ("Yüksek/kritikte BAKIMCI+") 2026-12-14

Kaynak: GitHub issue #18, [ADR-074](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-074).

Repolardaki lock dosyaları taranır, bilinen açığı olan paket sürümleri repo sayfasındaki "Güvenlik" sekmesinde uyarı olarak görünür. Yüksek ve kritik açıklarda repo yöneticilerine bildirim gider. Açık listesi (OSV) internet varsa günlük indirilir, yoksa ADMIN dosyadan yükler. Repoların paket listesi hiçbir zaman dışarı gönderilmez.

## 1. Kararlar

| # | Karar | ADR-074 |
|---|---|---|
| 1 | Açık verisi OSV toplu arşivleri (npm, PyPI); yerel PostgreSQL'e yalnızca gereken alanlar; geri çekilen kayıt uyarı üretmez | §1 |
| 2 | Çevrimiçi günlük indirme (varsayılan kapalı, yalnızca GET, ETag) ve çevrimdışı ADMIN yüklemesi (512 MiB) ile CLI; tek işlemde değiştirme; kendi zip okuyucumuz, zip bombası sınırları | §2 |
| 3 | `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `requirements.txt` (sabitlenmiş), `poetry.lock`; varsayılan dal; sınırlar; satır tabanlı ayrıştırıcılar; SemVer ve PEP 440 | §3 |
| 4 | Varsayılan dala push → tarama kuyruğu; veri güncellenince tüm repolar yeniden eşlenir | §4 |
| 5 | Uyarı `open` / `fixed` / `dismissed`; gerekçeyle kapatma, yeniden açma | §5 |
| 6 | Önem: GHSA, yoksa CVSS v3, yoksa bilinmiyor; zararlı paket kritik | §6 |
| 7 | Görme `repository.read`; kapatma `security_alert.manage` (BAKIMCI+); veri ve özet ADMIN (özet AUDITOR da) | §7 |
| 8 | Yeni yüksek/kritik uyarıda BAKIMCI+ zil ve e-posta, tarama başına tek bildirim | §8 |
| 9 | "Güvenlik" sekmesi ve sayı; yönetim panelinde veri kartı ve repo özeti | §9 |
| 10 | Audit: içe aktarma, kapatma, yeniden açma (içerik ve not metni yok) | §10 |

## 2. Veritabanı

Migration `phase22_dependency_alerts`:

- `security_advisories`: `id` (OSV kimliği, PK), `ecosystem` (`npm` | `PyPI`), `aliases text[]`, `summary` (≤ 500), `severity` (`critical | high | moderate | low | unknown`), `malicious bool`, `published_at`, `modified_at`.
- `security_advisory_packages`: `advisory_id → security_advisories` (CASCADE), `ecosystem`, `name` (normalize edilmiş), `ranges jsonb` (olaylar), `versions text[]`; indeks `(ecosystem, name)`.
- `advisory_sources`: ekosistem başına `source` (`online | upload | cli`), `etag`, `last_modified`, `imported_at`, `advisory_count`, `last_error`.
- `repository_dependencies`: `repository_id → repositories` (CASCADE), `commit_sha`, `manifest_path`, `ecosystem`, `name`, `version`; indeks `(ecosystem, name)`. Ayrıca `dependency_scan_repos`: kuyruk (`QUEUED | SCANNING | DONE | FAILED`, `scanned_commit`, `skipped jsonb`).
- `security_alerts`: `id uuid`, `repository_id`, `advisory_id` (RESTRICT değil: kayıt silinirse uyarı `fixed` yapılır, bağ metinle tutulur), `ecosystem`, `package_name`, `version`, `fixed_version`, `manifest_path`, `severity`, `state` CHECK, `dismissed_reason` CHECK, `dismissed_note` (≤ 500), `dismissed_by_id → users`, `dismissed_at`, `fixed_at`, `created_at`, `updated_at`; `UNIQUE (repository_id, advisory_id, package_name, manifest_path)`.
- `notifications.type` CHECK'ine `repository.security_alert`; izin matrisine `security_alert.manage` (MAINTAINER).

## 3. İş kalemleri

| ID | İş | Test |
|---|---|---|
| P22-01 | ADR-074, plan; DATABASE_DESIGN, SYSTEM_ARCHITECTURE (yeni `SecurityAlerts` modülü ve akışlar), SECURITY (veri girişi, zip sınırları, gizlilik, yetki), yol haritası, issue #18 | – |
| P22-02 | Paylaşılan: SemVer ve PEP 440 karşılaştırma, OSV aralık değerlendirme, önem (GHSA, CVSS v3 puanı); şemalar (uyarı, liste, kapatma isteği, veri durumu) | birim: tablo testleri (ön sürüm, epoch, post/dev, `introduced: 0`, `last_affected`, çoklu aralık, sürüm listesi), CVSS örnekleri |
| P22-03 | Lock dosyası ayrıştırıcıları (5 biçim), ad normalizasyonu (npm kapsamlı adlar, PEP 503), sınırlar | birim: gerçek örnek dosyalar, bozuk/yarım/aşırı büyük girdi, iç içe `node_modules`, takma adlar (`npm:`), `git+`/yerel bağımlılıklar atlanır |
| P22-04 | Zip okuyucu (merkezi dizin, Zip64, deflate) ve OSV içe aktarma (akış, doğrulama, tek işlemde değiştirme); CLI | birim: küçük örnek arşivler, Zip64, bozuk arşiv, zip bombası, çok büyük girdi; e2e: içe aktarma ve eski verinin korunması |
| P22-05 | Migration; tarama kuyruğu (push tetikleyicisi, iş), varsayılan dal ağacında dosya bulma, bağımlılık listesi, eşleme ve uyarı yaşam döngüsü; veri güncellenince yeniden eşleme | e2e: açıklı sürüm uyarı üretir, düzeltilmiş sürüm üretmez, güncelleme `fixed`, geri dönüş yeniden açar, yeni veri eski repolarda uyarı üretir, lock dosyası olmayan repo |
| P22-06 | Çevrimiçi eşitleme (zamanlayıcı, `ETag`, hata kaydı) ve ADMIN yükleme ucu (akışla diske, boyut sınırı, Nginx) | e2e: yerel test sunucusuyla indirme; ikinci çalıştırmada indirme yok; isteklerde repo bilgisi yok; ADMIN dışı `403`; audit |
| P22-07 | Uçlar: `GET …/security/alerts` (süzgeçler, sayılar), `POST …/security/alerts/:id/dismiss`, `POST …/reopen`; `GET/POST /admin/security/advisories…`, `GET /admin/security/summary`; bildirimler | e2e: okuyamayan `404`, DEVELOPER kapatamaz `403`, gerekçe zorunlu, audit içeriği; yüksek/kritikte BAKIMCI+ bildirimi, orta önemde yok, tekrar yok; özet ADMIN/AUDITOR |
| P22-08 | Arayüz: repo "Güvenlik" sekmesi (sayı, süzgeçler, satırlar, kapatma formu, yeniden açma) | bileşen testleri (XSS: paket adı ve özette `<img onerror>`) |
| P22-09 | Arayüz: yönetim panelinde veri kartı (durum, yükleme, şimdi güncelle, 7 günden eski uyarısı) ve repo özeti tablosu; bildirim metni | bileşen testleri |
| P22-10 | Duman testi (geliştirme ve HTTPS staging; küçük bir OSV örnek arşivi yüklenir), test raporu, `PROJECT_STATUS` | duman testi, 0 CSP ihlali |

## 4. Çıkış kriterleri

| # | Kriter |
|---|---|
| V1 | Sürüm karşılaştırması ve OSV aralık değerlendirmesi tablo testleriyle doğru (SemVer, PEP 440) |
| V2 | Beş lock dosyası biçimi ayrıştırılıyor; bozuk, kötü niyetli ya da aşırı büyük dosya çökertmiyor (boyut sınırı, süre sınırı), atlanan dosya nedeniyle görünüyor |
| V3 | Bilinen açıklı bir sürüm (test arşivi) uyarı üretiyor, düzeltilmiş sürüm üretmiyor; paket güncellenince uyarı "düzeldi" oluyor |
| V4 | Açık verisi internetsiz ortamda dosyadan yüklenebiliyor; bozuk ya da zip bombası arşiv reddediliyor ve eski veri bozulmuyor |
| V5 | Çevrimiçi eşitleme yalnızca genel arşivleri indiriyor, değişmemişse indirmiyor; isteklerde repo, paket ya da kullanıcı bilgisi yok |
| V6 | Veri güncellenince var olan repolarda yeni uyarılar oluşuyor (yeniden git okuması olmadan) |
| V7 | Uyarılar yalnızca repoyu okuyabilene görünüyor (`404`); kapatma BAKIMCI+ (`403`), gerekçe zorunlu, yeniden açılabiliyor; audit kaydında not metni yok |
| V8 | Yeni yüksek/kritik uyarıda BAKIMCI+ bildirim alıyor (zil, e-posta tercihine göre); orta/düşükte ve yeniden taramada bildirim yok |
| V9 | Yönetim panelinde veri durumu ve tüm repoların özeti; yalnızca ADMIN (özet AUDITOR da) |
| V10 | Duman testinde arşiv yükleme, uyarı, kapatma akışı; 0 CSP ihlali |

## 5. Kapsam dışı

- Otomatik güncelleme PR'ı (Dependabot updates).
- npm ve PyPI dışındaki ekosistemler (Go, Maven, Composer…).
- `package.json` ya da sabitlenmemiş `requirements.txt` satırlarından sürüm tahmini; yalnızca kesin sürümler taranır.
- Varsayılan dal dışındaki dalların ve PR'ların taranması.
- Açığın koda gerçekten ulaşılabilir olup olmadığının analizi.
