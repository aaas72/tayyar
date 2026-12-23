# Faz 15: Pages Uygulama Planı

> **Durum:** Onaylandı (2026-12-13), uygulanıyor · **Tarih:** 2026-12-13 · **Onay:** Faz 14 onayı ve "#1 Pages ile başla"; görünürlük ("şirket geneli" ek seçenek, girişsiz yok), yetki (repo yöneticisi) ve kaynak (dal ve CI) kararları 2026-12-13
> İlgili: [ADR-066](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-066) · GitHub issue #1 · [ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060) · [ADR-064](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-064) · [DATABASE_DESIGN](../architecture/DATABASE_DESIGN.md) §2.7 · [SECURITY_ARCHITECTURE](../architecture/SECURITY_ARCHITECTURE.md) §7

Faz 15 ile bir repodaki statik site şirket içinde kendi adresinde yayınlanır: kaynak dala push edilince site güncellenir, açık PR'lar için ayrı bir önizleme adresi oluşur. Düz HTML siteler dalın bir klasöründen, React/Vite gibi build gerektiren siteler dahili CI'ın çıktısından yayınlanır. Siteler uygulamadan ayrı ana bilgisayar adlarında çalışır; kimin görebileceği repo yetkileriyle belirlenir.

## 1. Kararlar

| # | Karar | Kaynak |
|---|---|---|
| 1 | Repo başına bir statik site; kaynak: dal klasörü veya CI çıktısı; push'ta otomatik yayın, PR önizlemesi, geri alma, SPA, `404.html` | ADR-066 §1, §6 |
| 2 | Her site ve önizleme ayrı ana bilgisayar adında: `<etiket>.<PAGES_DOMAIN>`, `<etiket>--pr-<n>.<PAGES_DOMAIN>`; `PAGES_DOMAIN` boşsa özellik kapalı | §2 |
| 3 | Görünürlük: repo erişimi olanlar (varsayılan) veya şirket geneli (giriş gerekli); girişsiz yok; önizlemeler hep repo erişimiyle | §3 |
| 4 | Ayarlar `repository.settings` (MAINTAINER+); şirket geneli onay sorusuyla, audit'li; ADMIN gerekçeyle durdurabilir | §3 |
| 5 | Siteye giriş: uygulamada tek kullanımlık 60 sn kod → site adında `__Host-tayyar_pages` çerezi; ana oturuma bağlı, en çok 12 saat | §4 |
| 6 | Nginx'te ayrı `server` bloğu yalnızca `/_pages/`'e iletir; API dosyayı diskten akıtır, kendi başlıklarıyla | §5 |
| 7 | Build: diske atomik çıkarma; 200 MB / 20 000 dosya; çıktıda secret taraması; son 5 yayın; build'ler yedeğe girmez | §6 |
| 8 | Etiket `<ad-alanı>-<repo>`'dan türetilir, sabit kalır, değiştirilebilir | §7 |

## 2. Veri modeli (migration `phase15_pages`)

| Tablo | İçerik |
|---|---|
| `pages_sites` | repo başına tek; etiket (unique), kaynak, dal, klasör, görünürlük, SPA, önizleme, yayındaki build, durdurma |
| `pages_builds` | site, commit, kaynak, klasör, durum, hata, boyut, dosya sayısı, CI işi |
| `pages_previews` | PR başına tek; PR numarası, head commit, build |
| `pages_auth_codes` | kod özeti, site, kullanıcı, ana oturum, önizleme numarası, son kullanma, kullanılma |
| `pages_sessions` | çerez özeti, site, kullanıcı, ana oturum, son kullanma |

Enum'lar: `PagesSource (BRANCH, CI)`, `PagesVisibility (REPOSITORY, INTERNAL)`, `PagesBuildState (QUEUED, RUNNING, READY, FAILED, EXPIRED)`. Ayrıntı: DATABASE_DESIGN §2.7.

## 3. API

| Uç | İş | İzin |
|---|---|---|
| `GET /v1/repos/:ns/:repo/pages` | site ayarı, adres, yayındaki build, son build'ler; `PAGES_DOMAIN` yoksa `enabled:false, configured:false` | `repository.read` |
| `PUT /v1/repos/:ns/:repo/pages` | aç / ayarla: kaynak, dal, klasör, görünürlük, SPA, önizleme, etiket | `repository.settings` |
| `DELETE /v1/repos/:ns/:repo/pages` | kapat (dosyalar zamanlayıcıyla silinir) | `repository.settings` |
| `POST /v1/repos/:ns/:repo/pages/builds` | dal kaynağında elle yeniden yayın | `repository.settings` |
| `POST /v1/repos/:ns/:repo/pages/builds/:id/activate` | eski bir build'i yayına al (geri alma) | `repository.settings` |
| `GET /v1/repos/:ns/:repo/pulls/:n` | yanıta `preview` (durum, adres) | `repository.read` |
| `PUT /v1/admin/repos/:ns/:repo/pages` | `{ enabled:false, reason }` durdurma / kaldırma | sistem ADMIN |
| `GET /v1/pages-auth?site=&preview=&path=` | yetki kontrolü, tek kullanımlık kod, siteye `302` | oturum |
| `PUT /internal/ci/jobs/:id/pages` | runner'dan tar akışı (kira token'ı) | runner |
| `GET`/`HEAD` `/_pages/<etiket>/<yol>` (yalnızca pages `server` bloğundan) | dosya sunumu, `/__tayyar/callback`, çıkış | site çerezi veya şirket geneli oturumu |

## 4. İş kalemleri

| ID | İş | Test |
|---|---|---|
| P15-01 | ADR-066, plan, DATABASE §2.7, SECURITY (güven sınırı, tehdit satırı), yol haritası, issue #1 bağlantısı | – |
| P15-02 | Migration, enum'lar, paylaşılan şemalar (`pages` ayar şeması, etiket kuralları ve türetme, `ci.yml`'de `pages.path`) | şema birim testleri |
| P15-03 | Build motoru: dal ağacını çıkarma (`ls-tree` + `cat-file --batch`), güvenli tar okuyucu, sınırlar, atomik taşıma, secret taraması, zamanlayıcı işi (kiralama, saklama, temizlik) | birim: gerçek git ile çıkarma; tar saldırı örnekleri (`..`, mutlak yol, symlink, hardlink, aygıt, dev boyut, PAX/GNU uzun ad); sınır aşımı |
| P15-04 | Tetikleyiciler: push / web merge (kaynak dal), PR aç / güncelle / kapat / merge (önizleme), CI işi bitişi; repo silme / geri yükleme / kalıcı silme / arşiv | e2e |
| P15-05 | Runner: `pages.path` olan iş başarıyla bitince Docker arşiv API'siyle çıktıyı alıp iç API'ye akıtma; iç uç ve sınırlar | runner birim (sahte Docker/API); e2e iç uç |
| P15-06 | Site sunumu: yol çözümleme, SPA, `404.html`, türler, başlıklar, `ETag`, yöntem kısıtı, `Host` doğrulaması | e2e: yol kaçışı, başlıklar, SPA, 404 |
| P15-07 | Giriş el sıkışması: kod, çerez, ana oturuma bağlılık, yetki değişimi, açık yönlendirme koruması, önizleme kuralı | e2e: çıkış sonrası erişim yok, yetkisi alınan 403, kod tekrar kullanılamaz, `path=//evil` reddi |
| P15-08 | Ayar API'si, audit, ADMIN durdurma, etiket benzersizliği ve ayrılmış adlar | e2e |
| P15-09 | Nginx: pages `server` bloğu (geliştirme ve üretim), ana blokta `/_pages/` 404; compose ortam değişkenleri, `pages_tls_*` secret'ları; INSTALL ve DISASTER_RECOVERY | staging: gerçek tarayıcıyla çerez ve CSRF denemeleri |
| P15-10 | Arayüz: ayarlar kartı, repo başlığı bağlantısı, PR önizleme kutusu, CI notu, `/pages-auth` ve erişim reddi sayfaları (önce maketlerle onay) | bileşen testleri |
| P15-11 | Duman testi (dal ve CI kaynağıyla yayın, önizleme, geri alma, yetkisiz erişim), README, test raporu, `PROJECT_STATUS` | duman testi, 0 CSP ihlali |

## 5. Çıkış kriterleri

| # | Kriter |
|---|---|
| O1 | Kaynak dala push edilen site en geç 1 dakika içinde kendi adresinde görünür; dal ve CI kaynağı ikisi de çalışır |
| O2 | Açık PR'ın önizleme adresi PR sayfasında görünür, yeni commit'le güncellenir, PR kapanınca kaldırılır |
| O3 | Repo erişimi olmayan kişi `REPOSITORY` siteyi ve hiçbir önizlemeyi açamaz; `INTERNAL` siteyi giriş yapan herkes açar, girişsiz kimse açamaz |
| O4 | Site JS'i uygulama oturum çerezini göremez ve uygulama API'sine oturum adına durum değiştiren istek yapamaz (staging'de tarayıcıyla denenir) |
| O5 | Bir sitenin JS'i başka bir gizli sitenin içeriğini okuyamaz (ayrı origin) |
| O6 | Uygulamadan çıkış, askıya alma veya yetkinin alınması siteye erişimi bir sonraki istekte bitirir |
| O7 | Kötü niyetli build çıktısı (yol kaçışı, bağlantılar, aşırı boyut) diske yazılmaz; yayındaki sürüm bozulmaz; secret içeren çıktı reddedilir |
| O8 | Geri alma eski build'i yayına alır; ayar değişiklikleri ve ADMIN durdurması audit'te, metadata'da kod/çerez yok |
| O9 | `PAGES_DOMAIN` boşken özellik kapalı ve anlaşılır |
| O10 | Duman testinde yayın, önizleme ve yetkisiz erişim akışları; 0 CSP ihlali (uygulama sayfalarında) |

## 6. Riskler ve açık noktalar

- **DNS ve sertifika (Q5):** üretimde joker DNS ve joker sertifika gerekir; sunucu kurulumunda (P10-13) yapılacak. Geliştirme ve staging `*.pages.localhost` ile çalışır.
- **Tarayıcı desteği:** `*.localhost` çözümlemesi Chrome, Firefox ve Edge'de yerleşik; Safari'de sistem ayarına bağlı (yalnızca geliştirmeyi etkiler).
- **Disk:** site başına en çok 5 yayın + önizlemeler; yönetim panelindeki disk göstergesine Pages kullanımı eklenir.
- **Runner'dan çıktı alma:** Docker arşiv API'si klasörü tar olarak verir; boyut sınırı runner tarafında da uygulanır (akış kesilir).
