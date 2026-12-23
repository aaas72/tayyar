# Faz 15 Test Raporu: Pages (statik siteler)

> **Tarih:** 2026-12-13 · **Kapsam:** P15-01 – P15-11 ([plan](PHASE_15_IMPLEMENTATION_PLAN.md), [ADR-066](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-066), GitHub issue #1) · **Durum:** Ürün sahibi onayladı (2026-12-13)

## 1. Özet

Bir repo, statik sitesini (HTML, CSS, JS, görsel) şirket içinde kendi adresinde yayınlayabiliyor: `https://<etiket>.<PAGES_DOMAIN>`. Ayar, repo ayarlarındaki **Pages** kartından yapılıyor.

- **Kaynak:**
  - **Dal:** bir dalın bir klasörü. Klasör `git archive` ile çıkarılıyor ve katı tar okuyucusundan geçiyor. Kaynak dala her push'ta (web merge dahil) yeniden yayınlanıyor.
  - **CI:** `.tayyar/ci.yml`'de bir işin `pages: { path: dist }` çıktısı. Runner, iş başarıyla bitince klasörü Docker arşiv API'siyle alıp iç API'ye akıtıyor. İşin sonucu bundan etkilenmiyor; yalnızca günlükte bir satır çıkıyor.
- **Build:** kuyruk `SKIP LOCKED` ile alınıyor. Sınırlar: site boyutu, dosya sayısı, dosya boyutu. Yol kaçışı, bağlantı, aygıt ve PAX/GNU uzun ad saldırıları reddediliyor. Çıktı secret taramasından geçiyor; push kontrolü kapalı olsa bile. Taşıma atomik. Son 5 yayın saklanıyor; yayınlanmayan build'ler 24 saatte siliniyor.
- **Önizleme:** açık her PR, head commit'iyle `<etiket>--pr-<n>` adresinde yayınlanıyor. PR kapanınca siliniyor. Önizlemeyi yalnızca repoyu okuyabilenler açabiliyor.
- **Giriş el sıkışması:** sitenin kendi oturumu yoksa tarayıcı uygulamanın `/pages-auth` sayfasına gidiyor.
  - Uygulama 60 sn geçerli, tek kullanımlık bir kod veriyor (veritabanında yalnızca SHA-256'sı duruyor).
  - Site kodu bir kez kullanıp kendi `__Host-tayyar_pages` çerezini koyuyor (HttpOnly, Secure, SameSite=Lax).
  - Uygulama çerezi uygulama alanından hiç çıkmıyor.
  - Site oturumu ana oturuma bağlı ve en çok 12 saat sürüyor.
- **Erişim:**
  - *Repo erişimi olanlar* (varsayılan): üyelik üzerinden `repository.read`; ADMIN'in sistem rolü sayılmıyor.
  - *Şirket geneli*: giriş yapan her aktif kullanıcı.
  - Anonim erişim yok.
  - Karar en çok 15 sn önbellekleniyor (ADR-066 §4.4).
- **Sunum:**
  - Yol çözümleme sırası: `index.html`, `.html` uzantısı, dizin yönlendirmesi, SPA, `404.html`.
  - Sabit tür tablosu kullanılıyor.
  - Başlıklar: CSP `frame-ancestors 'self'`, `nosniff`, `X-Robots-Tag: noindex`, `Referrer-Policy`, `Cache-Control: private`, `ETag`.
  - Yalnızca GET ve HEAD kabul ediliyor.
- **Yönetim:**
  - Ayar değişiklikleri önceki değerleriyle audit'e yazılıyor.
  - Geri alma (**Bu sürümü yayınla**) var.
  - Sistem ADMIN'i siteyi gerekçeyle durdurup yeniden açabiliyor; bu `admin.pages_suspended` / `admin.pages_resumed` olarak, override işaretiyle kaydediliyor.
  - Etiketler benzersiz ve ayrılmış adlar korunuyor.
- **Arayüz:**
  - Ayarlarda **Pages** kartı: kaynak, dal, klasör, görünürlük (şirket geneli için onay sorusu), önizleme, SPA, etiket, son yayınlar ve geri alma, yeniden yayınla, kapat, ADMIN durdurma.
  - Repo başlığında yayındaki sitenin bağlantısı.
  - PR sayfasında kontrollerin ve merge kutusunun üstünde **Önizleme** kutusu.
  - CI çalıştırma sayfasında "Pages'e yüklendi" notu.
  - `/pages-auth` sayfası ve erişim reddi sayfaları.
  - Yönetim panelindeki disk kartında "Pages siteleri" satırı.
- **Altyapı:**
  - Nginx site `server` bloğunu başlangıçta `PAGES_DOMAIN`'den üretiyor (`envsubst`, çıktı `/tmp`).
  - Ana blokta `/_pages/` 404 veriyor.
  - Compose'a `PAGES_*` ortam değişkenleri ve `pages_tls_*` secret'ları eklendi.
  - INSTALL §12 ve DISASTER_RECOVERY §5 güncellendi.
  - Geri yüklemeden sonra dosyası olmayan dal build'leri yeniden kuruluyor; CI build'leri "CI'ı yeniden çalıştırın" notuyla düşüyor.

Migration: `20261213120000_phase15_pages`. Yeni npm bağımlılığı yok.

| Paket | Test | Sonuç |
|---|---|---|
| `packages/shared` (Faz 15: etiket kuralları ve türetme, ayar şeması, `ci.yml` `pages.path`, ayrılmış adlar) | 360 | ✅ 360/360 |
| `apps/api` unit (Faz 15: gerçek `git` ile çıkarma, tar saldırı örnekleri, sınırlar, yol çözümleme, `PAGES_SCHEME` kuralı) | 602 | ✅ 602/602 |
| `apps/api` e2e (gerçek PostgreSQL ve `git`; Faz 15: 3 yeni dosya, 29 test) | 692 | ✅ 690/690, 2 atlandı (Docker testleri, önceki fazlardaki gibi; gerçek Docker Pages testi ayrıca geçti); tek tam koşu, 60 dosya |
| `apps/runner` (Faz 15: Pages yükleme akışı, gerçek Docker arşivi) | 44 | ✅ 39/39, 5 atlandı (Docker'sız); gerçek Docker testi `TAYYAR_DOCKER_TESTS=1` ile ayrıca geçti |
| `apps/web` (Faz 15: ayar kartı 8, önizleme kutusu 3, `/pages-auth` 4, CI notu ve başlık bağlantısı 1, disk satırı) | 390 | ✅ 390/390 |
| `pnpm lint`, `typecheck`, yasak API denetimi | – | ✅ temiz |
| Nginx yapılandırması (`nginx -t`, geliştirme ve üretim şablonları), `docker compose config` | – | ✅ |
| Tarayıcı duman testi (geliştirme, Chrome; Pages adımları eklendi) | 37 adım | ✅ 37/37, CSP ihlali 0 |
| Tarayıcı duman testi (HTTPS staging, ayrı site alan adı `pages.staging.test`, SSH dahil) | 38 adım | ✅ 38/38, CSP ihlali 0 |
| `pnpm db:drift`, `pnpm build` | – | ✅ fark yok, build temiz |
| gitleaks (Faz 15 commit'leri ve değişen dosyalar) | – | ✅ bulgu yok |

**Duman testi notları:**

- Geliştirme yığını (`localhost:8080`, siteler `*.pages.localhost:8080`) duman testinin kendi veritabanına (`tayyar_smoke`) bağlanarak koşturuldu. Geliştirme verisine dokunulmadı.
- Pages adımları:
  - Ayarlardan açılan dal sitesinin ilk yayını 6 sn'de hazırdı (O1: ≤ 1 dk).
  - Site, tek kullanımlık kodla açıldı: adreste kod kalmadı ve JS çerez okuyamadı.
  - Sitenin JS'i uygulama API'sini okuyamadı (CORS) ve uygulamadan çıkış yaptıramadı (Origin/CSRF).
  - Push siteyi güncelledi; listeden geri alma çalıştı.
  - PR önizlemesi merge kutusunun üstünde göründü. Önizlemenin JS'i ana siteyi okuyamadı.
  - CI kaynağında işin `dist` çıktısı yayına girdi ve çalıştırma sayfasında not göründü.
  - Repoya erişimi olmayan DEVELOPER siteye de önizlemeye de "Erişim yok" sayfasıyla geri çevrildi.
- İlk koşular betikteki üç hata yüzünden durdu; hiçbiri ürün hatası değildi:
  1. CI reposunun `main` dalı önceki adımda korunmuştu; site ayrı bir dala alındı.
  2. Bilerek denenen ve engellenen çapraz site istekleri konsolda hata sayılıyordu; bunlar beklenen hata olarak ayrıldı.
  3. CI sitesinden sonra uygulamaya dönülmüyordu.
- Ayrıca önceki bir koşudan kalan başsız Chrome süreci (aynı hata ayıklama portu) bir koşuyu bozdu. Süreç kapatıldı.

## 2. Çıkış kriterleri

| # | Kriter | Kanıt |
|---|---|---|
| O1 | Kaynak dala push edilen site en geç 1 dakika içinde kendi adresinde görünür; dal ve CI kaynağı ikisi de çalışır | e2e `pages-build` O1 (açınca ve push'ta yayın; başka dala push bir şey yapmaz); e2e `pages-ci` O1 (kiralamada `pagesPath`, yükleme yayında); duman testi (dal: ilk yayın 6 sn; CI: `dist` çıktısı yayında) |
| O2 | Açık PR'ın önizleme adresi PR sayfasında görünür, yeni commit'le güncellenir, PR kapanınca kaldırılır | e2e `pages-build` O2 (önizleme ucu `queued` → `ready`, kapanınca `null`); e2e `pages-ci` O2 (PR sonradan açılsa da build hazır); e2e `pages-site` O2 (kendi adresinden sunulur); web bileşen testi; duman testi (merge kutusunun üstünde, açılıyor) |
| O3 | Repo erişimi olmayan kişi `REPOSITORY` siteyi ve hiçbir önizlemeyi açamaz; `INTERNAL` siteyi giriş yapan herkes açar, girişsiz kimse açamaz | e2e `pages-site` O6 matrisi (üye olmayan ve üye olmayan ADMIN reddedilir, şirket geneli herkese açık, girişsiz kişi uygulamaya yönlenir); duman testi (DEVELOPER siteyi ve önizlemeyi açamadı) |
| O4 | Site JS'i uygulama oturum çerezini göremez ve uygulama API'sine oturum adına durum değiştiren istek yapamaz | e2e `pages-site` O4 (kod tek kullanımlık ve 60 sn, oturuma bağlı; site çerezi ayrı, `HttpOnly`/`Secure`/`__Host-`); duman testi **HTTPS staging**, site alan adı uygulamadan ayrı (`*.pages.staging.test` / `127.0.0.1`): JS çerez göremedi, uygulama API'sini okuyamadı (CORS), çıkış isteği oturumu kapatmadı; geliştirmede de aynı |
| O5 | Bir sitenin JS'i başka bir gizli sitenin içeriğini okuyamaz (ayrı origin) | Her site ve önizleme ayrı ana bilgisayar adında; e2e `Host` doğrulaması (yalnızca kendi etiketi); duman testi (önizlemenin JS'i ana siteyi okuyamadı) |
| O6 | Uygulamadan çıkış, askıya alma veya yetkinin alınması siteye erişimi bir sonraki istekte bitirir | e2e `pages-site` O6: durdurulan site hemen 404; yetkisi alınan kişi ve çıkış yapan kişi en geç 15 sn sonra (ADR-066 §4.4'teki önbellek) 403 / girişe yönlendirme |
| O7 | Kötü niyetli build çıktısı diske yazılmaz; yayındaki sürüm bozulmaz; secret içeren çıktı reddedilir | birim: tar saldırı örnekleri (`..`, mutlak yol, symlink, hardlink, aygıt, dev boyut, PAX/GNU uzun ad), sınır aşımı; e2e `pages-build` O7 (klasör yok, secret; push kontrolü kapalıyken bile, değer gösterilmez); e2e `pages-ci` O7 (bağlantı, eksik klasör, secret; yayındaki site kalır) |
| O8 | Geri alma eski build'i yayına alır; ayar değişiklikleri ve ADMIN durdurması audit'te, metadata'da kod/çerez yok | e2e `pages-build` O8 (geri alma ve audit; önceki değerler; ADMIN durdurma `adminOverride`); duman testi (listeden geri alma) |
| O9 | `PAGES_DOMAIN` boşken özellik kapalı ve anlaşılır | e2e (ayar ucu `configured: false`, değişiklik `404 pages_disabled`); web bileşen testi ("yapılandırılmamış" notu); duman testi bu durumda Pages adımlarını atlar |
| O10 | Duman testinde yayın, önizleme ve yetkisiz erişim akışları; 0 CSP ihlali | duman testi geliştirmede 37/37, HTTPS staging'de 38/38 (SSH adımı dahil); CSP ihlali 0 |

## 3. Staging denemesi (O4)

Geliştirmede site (`*.pages.localhost`) ile uygulama (`localhost`) tarayıcı için aynı site sayılır. Bu yüzden çerez yalıtımı ayrı alan adlı staging'de sınandı:

- Staging ayarları: `PAGES_DOMAIN=pages.staging.test`, `PAGES_PORT=8443`.
- Sertifikada `*.pages.staging.test` var.
- Chrome bu alanı `UI_SMOKE_HOST_RULES` ile 127.0.0.1'e çözdü.
- Uygulama `https://127.0.0.1:8443` adresindeydi.

Sonuç: duman testi 38/38 geçti. Site kendi çerezini aldı ve JS'i çerez okuyamadı. Uygulama API'sini okuma isteği CORS'a takıldı. Oturum adına gönderilen çıkış isteği uygulama oturumunu kapatmadı. Önizleme ana siteyi okuyamadı.

Staging yöneticisinin parolası, ürün sahibinin izniyle ürünün kendi "parolamı unuttum" e-postasıyla yenilendi (Mailpit).

## 4. Bilinen sınırlar

- **ADR-025'e bilinçli istisna:** *Şirket geneli* bir sitenin yayınlanan dosyalarını giriş yapan herkes görür. Repo gizli kalır. Onay sorusu ve audit bunu söylüyor.
- **Secret taraması bir kaza önleyicidir, güvenlik sınırı değildir.** İstemci koduna giren her değer görünür. README bunu açıkça yazıyor.
- **Erişim kararı en çok 15 sn önbellekleniyor.** Yetkisi alınan kişi bu süre içinde siteyi görmeye devam edebilir. Durdurulan site ise hemen kapanır.
- **Yedekler Pages dosyalarını içermiyor.** Geri yüklemeden sonra dal build'leri yeniden kuruluyor; CI kaynaklı siteler CI yeniden çalışana kadar yayında olmuyor.
- **Kapsam dışı:** özel alan adı, sunucu tarafı kod, form işleme, internete açık yayın, site başına parola, iframe içinde önizleme, tag/release'ten yayın.
