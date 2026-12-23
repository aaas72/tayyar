# Faz 16 Test Raporu: Tarayıcıdan dosya düzenleme ve yükleme

> **Tarih:** 2026-12-13 · **Kapsam:** P16-01 – P16-08 ([plan](PHASE_16_IMPLEMENTATION_PLAN.md), [ADR-067](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-067), GitHub issue #2) · **Durum:** Ürün sahibi onayladı (2026-12-13)

## 1. Özet

Push yetkisi olan kişi, küçük değişiklikleri klonlamadan tarayıcıda yapabiliyor. Her kayıt kullanıcının adıyla tek bir commit oluyor.

- **Dosya görünümünde:**
  - **Düzenle** (kalem): satır numaralı sade editör (bağımlılık eklenmedi), Markdown için **Önizleme**, kendi satır diff'iyle **Değişiklikler** sekmesi. Bu diff mevcut diff görünümüyle çiziliyor.
  - Üstteki yol değiştirilince dosya yeniden adlandırılıyor ya da taşınıyor.
  - **Sil** (çöp kutusu).
- **Klasör görünümünde:** **Dosya ekle ▾** menüsünde *Yeni dosya oluştur* ve *Dosya yükle*.
  - Yükleme sürükle-bırakla, dosya ya da klasör seçerek yapılıyor; klasör yapısı korunuyor.
  - Liste, sınır uyarılarıyla geliyor.
  - Boş repo ilk sayfada iki düğmeyi de sunuyor.
- **Commit penceresi:** **Değişiklikleri kaydet…** düğmesi tarayıcının kendi `<dialog>` öğesini açıyor.
  - Alanlar: mesaj (öneriyle), açıklama, hedef.
  - Hedef seçenekleri: doğrudan dal ya da yeni dal (`<kullanıcı>-patch-<n>`) + pull request.
  - Korumalı dalda doğrudan seçenek kapalı ve nedeni yazıyor.
  - Kaydedilmemiş değişiklikte sayfadan çıkmadan önce soruluyor.
- **API:**
  - `POST /api/v1/repos/:ns/:repo/commits` ve `GET …/edit-context`.
  - Kontroller push'taki aynı fonksiyonlarla yapılıyor: `repository.push`, arşiv, yazma dondurma ve disk doluluğu, dal koruması (`protectionRefusal`), secret taraması (ref değişmeden önce).
  - Yazma: `GitWriter.commitChanges` (`hash-object`, yalnızca değişen dizinler için alttan üste `ls-tree`/`mktree`, `commit-tree`). Ardından CAS ile `update-ref`.
  - Commit'ten sonra `RefUpdatesService.applied` çalışıyor: CI, Pages, açık PR ucu, bildirim.
  - Audit `repository.file_committed` / `repository.file_commit_refused`: yollar var, içerik yok.
  - Yeni git alt komutu eklenmedi.
- **Eşzamanlılık:** istek, editör açıldığındaki dal ucunu (`baseOid`) taşıyor.
  - Dal ilerlediyse yalnızca bu commit'in dokunduğu yollara (taşımada kaynak dahil) bakılıyor.
  - Bunlar değiştiyse `409 file_changed` dönüyor, yollar listeleniyor ve üzerine yazılmıyor.
  - Başka dosyaların değişmesi engel değil.
- **Sınırlar:**
  - Dosya başına 10 MB, commit başına 25 MB ve 100 dosya (`WEB_COMMIT_*`).
  - Yalnızca commit ucu, kendi akışla sayılan gövde sınırıyla 40 MB'a kadar gövde okuyor (Nginx de bu yolda 40 MB). Oturumu ya da token'ı olmayan istek varsayılan 100 KB sınırında kalıyor.
  - Metin dosyalarında CRLF ve BOM korunuyor. İkili dosya, symlink ve submodule düzenlenemiyor; ikili dosya yüklemeyle değiştirilebiliyor.

Migration yok. Yeni npm bağımlılığı yok.

| Paket | Test | Sonuç |
|---|---|---|
| `packages/shared` (Faz 16: yazılabilir yol kuralları ve saldırı örnekleri, commit isteği, satır sonu/BOM, mesaj önerileri) | 366 | ✅ 366/366 |
| `apps/api` unit (Faz 16: gerçek `git` ile `commitChanges`: düzenle, oluştur, derin klasör, ikili, sil, boşalan klasör, taşı ve kip, ret durumları, değişiklik yok, boş repo; `fsck --strict`) | 609 | ✅ 609/609 |
| `apps/api` e2e (gerçek PostgreSQL ve `git`; Faz 16: `web-edit` 11 test, Pages'e yayın 1 test ayrı sıralı dosyada) | 704 | ✅ 702/702, 2 atlandı (62 dosya) |
| `apps/runner` | 44 | ✅ 39/39, 5 atlandı (Docker'sız) |
| `apps/web` (Faz 16: editör, commit penceresi, yükleme, silme 12; depo görünümündeki düğmeler 1; satır diff'i, adresler, hata mesajları, base64 5) | 407 | ✅ 407/407 |
| `pnpm lint`, `typecheck`, yasak API denetimi | – | ✅ temiz |
| Nginx yapılandırması (`nginx -t`, commit yolunun 40 MB sınırı) | – | ✅ |
| Tarayıcı duman testi (geliştirme, Chrome; Faz 16 adımları eklendi) | 39 adım | ✅ 39/39, CSP ihlali 0 |
| Tarayıcı duman testi (HTTPS staging) | 40 adım | ✅ 40/40, CSP ihlali 0 |
| `pnpm db:drift`, `pnpm build` | – | ✅ fark yok, derleme temiz |
| gitleaks (Faz 16 commit'leri) | – | ✅ bulgu yok |

**Duman testi notları:**

- Geliştirme yığını (`localhost:8080`) duman testinin kendi veritabanına (`tayyar_smoke`) bağlanarak koşturuldu. Geliştirme verisine dokunulmadı.
- Faz 16 adımları:
  - Henüz olmayan bir klasörde yeni dosya açıldı; içindeki XSS denemesi metin olarak kaldı.
  - Düzenlemede satır diff'i göründü.
  - Düzenleme sürerken başka biri aynı dosyayı push etti: kayıt reddedildi ve öteki değişiklik korundu. Yeniden yükleyince kayıt geçti.
  - İkili dosya yüklendi; `/raw` aynı baytları verdi. Dosya kendi sayfasından silindi.
  - Anahtar içeren dosya `anahtar.js:1 · AWS erişim anahtarı · AKIA…` ile reddedildi. Değer, kullanıcının kendi metin kutusu dışında sayfanın hiçbir yerinde yoktu.
  - Korumalı `main`'de yalnızca yeni dal seçeneği vardı; kayıt PR sayfasına götürdü.
  - Audit'te yollar vardı, içerik yoktu.
  - Repoyu okuyamayan DEVELOPER editörde "bulunamadı" gördü; commit ucu ona 404 döndü.
- **Duman testinin bulduğu iki ürün hatası** (ikisi de düzeltildi ve testlerle sabitlendi):
  1. Var olmayan bir klasörde "Yeni dosya" açılınca `edit-context` `404 path_not_found` veriyordu; yeni dosya yeni klasörü oluşturabilmeli. Artık `file: null` dönüyor ve olmayan bir dosyanın editörü bunu söylüyor.
  2. Next.js (`cacheComponents`) gezilen sayfaları DOM'da gizli tutuyor. Geri gelinen editör, dal ilerlemiş olsa bile eski formu gösterebiliyordu. Artık editör ve yükleme sayfası dal ucu ve yol ile anahtarlı; dal ilerlediyse form baştan başlıyor.
- Betiğin kendi sorunları:
  - Gizli tutulan sayfadaki editöre yazıyordu; Faz 16 adımları artık yalnızca ekranda görünen öğelere bakıyor.
  - Bilerek reddedilen commit'lerin 409/422 yanıtları ve tarayıcının betikli gezintide "kaydedilmemiş değişiklik" sorusunu engellemesi beklenen hata olarak ayrıldı.
  - Önceki bir koşudan kalan başsız Chrome süreci kapatıldı.
- İlk tam e2e koşusu Docker imaj derlemesiyle aynı anda çalıştı. Beş test 5 sn zaman aşımına düştü (alerts, ci-trigger, pages-build). Tek başlarına 29/29 geçtiler.
- Yüksüz tam koşuda bir test hatası çıktı: `web-edit`'in Pages kontrolü, `pages-build` testiyle aynı anda build kuyruğunu çalıştırıyordu ve kuyruk geneldir. Bu kontrol, tek başına çalışan sıralı bir dosyaya taşındı (`web-edit-pages.serial.e2e-spec.ts`); yukarıdaki sayı sonraki temiz tam koşudan.

## 2. Çıkış kriterleri

| # | Kriter | Kanıt |
|---|---|---|
| P1 | DEVELOPER bir dosyayı düzenleyip korumasız dala commit eder; commit'in yazarı kullanıcı, mesajı girilen metin; yalnızca o dosya değişir, diğer dosyaların kipleri korunur | e2e `web-edit` P1 (yazar, üst commit, mesaj ve açıklama; diğer girdiler aynı, `run.sh` 100755); birim `commitChanges` (symlink, submodule, alt dizinler aynı); web bileşen testi (CRLF ve BOM geri yazılıyor); duman testi |
| P2 | Yeni dosya, yeniden adlandırma/taşıma, silme ve çoklu yükleme (klasör yapısıyla) tek commit olarak çalışır; boş repoda ilk dosya oluşturulabilir | e2e P2 (dördü tek commit'te; ikili içerik aynı bayt; boş repoda ilk commit ve `HEAD`); birim (boşalan klasör kalkar, taşımada kip korunur); web bileşen testleri (yükleme base64, klasör öneki); duman testi (yeni klasörde dosya, yükleme, silme) |
| P3 | Korumalı dalda doğrudan commit seçeneği yoktur ve API reddeder; yeni dal + PR akışı çalışır | e2e P3 (`edit-context` `directBlocked: pull_request_required`; doğrudan `403 branch_protected`, dal yerinde; yeni dal ve PR; alınmış ad `409`; korumalı ada yeni dal `push_role`); web bileşen testi (seçenek kapalı, nedeni yazıyor, PR'a gidiyor); duman testi |
| P4 | REPORTER/GUEST düğmeleri görmez, API'yi çağırırsa 403; repoyu göremeyen 404 | e2e P4 (REPORTER `403`, yabancı `404`, `api:read` token `403`, `api:write` token çalışır); web bileşen testi (okuyucuda, etikette ve arşivli repoda düğme yok); duman testi (DEVELOPER göremediği reponun editöründe "bulunamadı", API `404`) |
| P5 | Secret içeren değişiklik reddedilir (push'taki kurallar ve işaret); değer hiçbir kayıtta yok; ref değişmez | e2e P5 (`422 secret_detected`, maskeli önizleme; yanıt ve audit'te değer yok; dal yerinde; `tayyar:allow-secret` geçiyor); web bileşen testi (bulgular listesi); duman testi |
| P6 | Arşivli repoda ve yazma dondurmada düzenleme yapılamaz | e2e P6 (arşivde `403` ve `canCommit: false`; dondurmada `503 write_freeze`); web bileşen testi (arşivli repoda düğme yok) |
| P7 | Aynı dosyayı iki kişi düzenlerse ikincisi üzerine yazmaz, uyarı alır; başka bir dosyanın değişmesi kaydetmeyi engellemez | e2e P7 (`409 file_changed` ve yollar; taşımada kaynak sayılıyor; başka dosya kaydı geçiyor ve iki değişiklik de duruyor); web bileşen testi (uyarı, metin kaybolmuyor); duman testi (araya giren gerçek push) |
| P8 | Web commit'i CI'ı ve Pages'i push gibi tetikler; açık PR'ın ucu güncellenir | e2e P8 (`.tayyar/ci.yml` commit'i `PUSH` çalıştırması başlattı; sıralı e2e'de tarayıcı commit'i Pages build'ini kuyruğa soktu ve yayınlanan `index.html` yeni içerik oldu; açık PR'ın `headSha` ve `refs/pull/<n>/head` yeni commit) |
| P9 | Yol saldırıları (`..`, `.git`, mutlak yol, NUL, çakışma) ve sınır aşımı reddedilir; depo `fsck --strict` temiz | shared birim (saldırı örnekleri); e2e P9 (`400` yollar, aynı yola iki değişiklik, geçersiz `baseOid`; `path_conflict`, `path_not_found`, `path_exists`, `unsupported_entry`, `invalid_content`, `no_changes`; dosya/toplam/adet ve istek gövdesi `413`; dal yerinde; `fsck --strict`); birim `commitChanges` her testte `fsck --strict` |
| P10 | Duman testinde düzenleme, yükleme, PR ve ret akışları; 0 CSP ihlali; audit'te içerik yok | duman testi geliştirmede 39/39, HTTPS staging'de 40/40; CSP ihlali 0; audit'te yollar var, içerik yok |

## 3. Bilinen sınırlar

- **Editör sade:** sözdizimi renklendirme, arama/değiştirme ve otomatik girinti yok. Tab tuşu odağı taşıyor (erişilebilirlik); girinti boşlukla yazılıyor.
- **Eşzamanlılık uyarısı birleştirme yapmıyor.** Aynı dosya değiştiyse kullanıcı metnini kopyalayıp sayfayı yenilemeli. Bu, ADR-067 §5'te bilerek seçildi.
- **Karışık satır sonları:** hem CRLF hem LF içeren bir dosya kaydedilince tamamı CRLF oluyor.
- **Büyük işler klonla yapılmalı:** sınırların üstü, ikili dosya düzenleme, symlink ve submodule tarayıcıda yapılamıyor.
- **Bir commit en çok 25 MB ve 100 dosya.** Nginx sınırı (40 MB) ile `WEB_COMMIT_MAX_BYTES` birlikte yükseltilmeli (README'de yazıyor).
