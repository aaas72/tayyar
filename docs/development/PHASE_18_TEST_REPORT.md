# Faz 18 Test Raporu: Blame görünümü

> **Tarih:** 2026-12-13 · **Kapsam:** P18-01 – P18-06 ([plan](PHASE_18_IMPLEMENTATION_PLAN.md), [ADR-069](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-069), GitHub issue #4) · **Durum:** Ürün sahibi onayladı (2026-12-13: "Onaylıyorum, #5'e geç")

## 1. Özet

Bir dosyanın her satırını son değiştiren commit görülebiliyor: kim, ne zaman, hangi commit mesajıyla.

- **Arayüz:**
  - Adres: `/<ns>/<repo>/blame/<ref>/<yol>`.
  - Metin dosyalarının başlığında **Kod | Blame** seçicisi var. Etkin bölüm kalın yazılı ve çerçeveli.
  - Aynı commit'ten gelen ardışık satırlar tek blok. Bloğun solunda göreli tarih, yazar, commit konusu ve kısa SHA var; konu ve SHA commit sayfasına gidiyor.
  - 5 tonlu yaş şeridi: dosyanın en eski commit'i en soluk, en yenisi en koyu.
  - ↺ bağlantısı, o commit'ten önceki hâlin blame'ini satırıyla (`#L<n>`) açıyor. Dosya yeniden adlandırılmışsa eski yolu kullanıyor; ilk commit'te bağlantı yok.
  - `#L<n>` satırı işaretliyor ve satıra kaydırıyor. Kod görünümüyle aynı kanca kullanılıyor (`useLineTarget`).
  - Dar ekranda yazar gizleniyor, bilgi sütunu daralıyor; sayfa yana taşmıyor.
  - İkili, büyük, zaman aşımına uğrayan ve boş dosyalar için Türkçe mesajlar var.
- **API:** `GET /api/v1/repos/:ns/:repo/blame?ref=&path=`.
  - Erişim: `repository.read` gerekiyor; okuyamayan kullanıcı `404` alıyor. `api:read` token'ıyla da çalışıyor. Audit kaydı yok (okuma).
  - Yanıt: `commit`, `path`, `lines`, `commits` (yazar, zaman, konu, `previous`, `boundary`), `ranges`. E-posta adresi yanıtta yok.
  - Sınırlar git çalışmadan önce kontrol ediliyor. Yalnızca metin dosyaları; ikili dosyalar `422 blame_binary`, 1 MiB ya da 5000 satırı aşan dosyalar `422 blame_too_large`.
  - Süre sınırı 10 sn. Aşılırsa git süreci durduruluyor ve `503 blame_timeout` dönüyor.
  - Sonuçlar bellekte tutuluyor (LRU, 64 sonuç / 32 MB). Aynı commit ve yol için git bir kez çalışıyor.
- **Git:**
  - Komut: `blame --porcelain --no-textconv --ignore-revs-file= <commit-oid> -- <yol>`. Revizyon her zaman çözülmüş commit OID'i; kullanıcının yazdığı ref git'e gitmiyor.
  - `GitRunner`, `blame` için yok sayılan satır işaretlerini kapatıyor (`BLAME_HARDENING`).
  - Porcelain çıktısını ayrıştıran kod yazıldı. Git'in C tırnaklı yollarını (`"…\303\274…"`) da çözüyor.

**ADR'ye işlenen düzeltme:** ADR-069'da yazdığım `-c blame.ignoreRevsFile=` ayarı, reponun kendi yapılandırmasındaki yok sayma listesini sıfırlamıyor. Bunu gerçek git ile birim testi gösterdi. Komut `--ignore-revs-file=` olarak değişti. ADR-069, GIT_ENGINE_DESIGN §6 ve plan güncellendi; test, repoda liste tanımlıyken sonucun değişmediğini doğruluyor.

Migration yok. Yeni npm bağımlılığı yok.

| Paket | Test | Sonuç |
|---|---|---|
| `packages/shared` (Faz 18: şema, yaş tonu) | 376 | ✅ 376/376 |
| `apps/api` unit (Faz 18: gerçek git ile blame 6 test) | 626 | ✅ 626/626 |
| `apps/api` e2e (gerçek PostgreSQL ve `git`; Faz 18: `blame` 4 test) | 718 | ✅ 716/716, 2 atlandı (64 dosya), üçüncü koşu (§4) |
| `apps/runner` | 44 | ✅ 39/39, 5 atlandı (Docker'sız) |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `apps/web` (Faz 18: blame görünümü 6; blame adresi 1 kontrol) | 433 | ✅ 433/433 |
| `pnpm lint`, `typecheck`, yasak API denetimi | – | ✅ temiz |
| Tarayıcı duman testi (geliştirme, Chrome; Faz 18 adımları eklendi) | 43 adım | ✅ 43/43, CSP ihlali 0, dördüncü koşu (§4) |
| Tarayıcı duman testi (HTTPS staging) | 44 adım | ✅ 44/44, CSP ihlali 0, ilk koşu |
| `pnpm db:drift`, `pnpm build` | – | ✅ fark yok, derleme temiz |
| gitleaks (Faz 18 commit'leri) | – | ✅ bulgu yok |

## 2. Çıkış kriterleri

| # | Kriter | Kanıt |
|---|---|---|
| B1 | Blame sonucu `git blame` çıktısıyla birebir aynı (gerçek git reposunda birim test) | `git-reader.blame.spec.ts`: üç commit'lik repoda her satır için commit, özgün satır numarası, yazar, zaman, konu, `previous` ve `boundary` alanları ile satır içeriği, `git blame --line-porcelain` çıktısıyla karşılaştırılıyor. Yeniden adlandırma, BOM, CRLF, sekme, emoji, boş satır, `<img onerror>` satırı ve tırnaklı yol durumları var. Ayrıca boş dosya, repoda tanımlı yok sayma listesi, süre aşımı ve OID olmayan revizyonun reddi test ediliyor |
| B2 | Aynı commit'ten gelen ardışık satırlar tek blokta; blokta yazar, kısa SHA (commit sayfasına bağlantı), konu, göreli tarih; yaş şeridi | Web testleri: bitişik aralıklar tek blokta birleşiyor; konu ve kısa SHA commit sayfasına gidiyor; tonlar en eskiden en yeniye 0, 2, 4. Duman testi: iki commit'ten üç blok, konular ve aynı commit'te aynı ton |
| B3 | "Bu commit'ten önceki hâli" bir önceki revizyonun blame'ini açar (yeniden adlandırılmış yolda da); ilk commit'te bağlantı yok | Birim testi: `previous` eski yolu ve tırnaklı yolu doğru veriyor. Web testi: bağlantı `/blame/<önceki>/<eski yol>#L<n>`. Duman testi: ↺ önceki hâli satır işaretli açtı; ilk commit'te bağlantı yok |
| B4 | Dosya görünümünden Kod \| Blame seçiciyle geçilir; `#L<n>` blame'de satırı işaretler | Web testleri: seçicinin iki yönü, etkin bölüm işaretli, Kod görünümü blame istemiyor, `#L3` işaretleniyor. Duman testi: seçiciyle geçildi; dar ekranda `#L2` işaretli |
| B5 | İkili ve sınırı aşan dosyada anlaşılır mesaj; süre sınırı aşımı `503 blame_timeout`, sunucu takılmaz | e2e: PNG ve NUL içeren dosya `blame_binary`; 5001 satır ve 1 MiB + 1 bayt `blame_too_large`; tam 5000 satır çalışıyor; dizin `not_a_file`; olmayan yol ve ref `404`; `../` `400`; süre aşımı `503 blame_timeout`, sonraki istek çalışıyor. Birim: git 1 ms sınırda durduruluyor (`GitTimeoutError`). Web: mesajlar, ikili dosyada seçici yok ve blame istenmiyor |
| B6 | Okuma yetkisi olmayan kullanıcı `404` alır; `api:read` token çalışır | e2e: yabancı `404`, oturumsuz `401`, `api:read` token `200`. Duman testi: DEVELOPER, ADMIN'in reposunda sayfada ve API'de reddedildi |
| B7 | Yazar adı, commit konusu ve satırlar yalnızca metin olarak gösterilir (XSS testi) | Web testi: konuda ve satırda `<img onerror>` metin olarak duruyor, DOM'da `img`/`script` yok. Duman testi: önceki hâldeki `<img onerror>` satırı metin, `window.__xss17` tanımsız. e2e: konu ve satır olduğu gibi dönüyor, yanıtta `@` yok |
| B8 | Duman testinde blame akışı; 0 CSP ihlali | Geliştirmede 43/43, HTTPS staging'de 44/44; CSP ihlali 0 |

## 3. Duman testi adımları

Blame adımları Faz 17'nin arama reposunu kullanıyor. İki push'tan sonra `useOturum.ts` dosyasının 1. ve 3. satırları "Oturum kancası", 2. satırı "Kanca değişti" commit'inden geliyor.

1. Dosya sayfasında Kod | Blame seçicisi göründü; "Blame" tıklandı.
2. İki commit'ten üç blok geldi: konular doğru, aynı commit'in blokları aynı tonda, ↺ yalnızca sonraki commit'te.
3. ↺ ile önceki hâl açıldı: satır işaretli, `<img onerror>` satırı metin, tek blok, ilk commit'te ↺ yok.
4. Dar ekranda `#L2` işaretlendi, sayfa yana taşmadı.
5. DEVELOPER aynı blame sayfasında "Repo bulunamadı ya da erişim yetkiniz yok" gördü; API `404` döndü.

Ekran görüntüleri (açık ve koyu tema, masaüstü ve dar ekran) iki görsel hatayı gösterdi. Testler bunları yakalamıyordu; ikisi de düzeltildi:

1. En eski ton `--heat-0` idi. Bu renk takvimdeki "katkı yok" rengi ve neredeyse sayfa arka planıyla aynı, bu yüzden eski satırlarda şerit görünmüyordu. En eski ton artık soluk `--heat-1`.
2. Blame sayfasında gri "Kod" bölümü basılı gibi duruyordu. Etkin bölüm artık kalın ve çerçeveli.

## 4. Başarısız koşular

**Tam e2e:** sayılar üçüncü koşudan.

1. **İlk koşu: 4 hata** (712 geçti). `alerts` (3) ve `pages-build` (1) testleri 5 sn sınırını aştı. İki dosya tek başına 20/20 geçti; blame testleri bu koşuda da geçti.
2. **İkinci koşu: 1 hata** (715 geçti). Yine `alerts`.
   - **Neden:** her uyarı değişikliği, test veritabanındaki her aktif ADMIN'e e-posta kuyruğa yazıyor. e2e kullanıcıları hiç silinmiyor ve veritabanında 1.048 aktif ADMIN birikmiş. Tek başına bile en yavaş test 3,3 sn sürüyor; tam paketin yükü altında 5 sn'yi aşıyor. Sayı her koşuda büyüyor.
   - **Düzeltme:** `alerts` dosyasının test sınırı 30 sn yapıldı, nedeni yorumda yazıyor. Kontrollerin hiçbiri değişmedi.
   - **Kök neden açık konu olarak kaldı:** test veritabanının büyümesi ([PROJECT_STATUS](../PROJECT_STATUS.md) "Açık konular").
3. **Üçüncü koşu: 716/716**, 2 atlandı.

`pages-build` yalnızca ilk koşuda bir kez süre aşımına uğradı; ona dokunulmadı.

**Geliştirme duman testi:** sayılar dördüncü koşudan.

1. **İlk koşu:** 3 adımdan sonra durdu. Ekran görüntüsü klasörü yoktu ve betik oluşturmuyor; ürün hatası değil.
2. **İkinci koşu:** 4. adımda davet e-postası beklenirken durdu.
   - **Neden:** API'deki gönderici 15 sn'de bir çalışıyor; betik de e-postayı tam 15 sn bekliyordu. Bu koşuda davet, göndericinin bir turundan 0,9 sn sonra kuyruğa girdi ve tam bir tur bekledi (kuyruğa 18:00:40,9'da girdi, Mailpit'e 18:00:55,9'da ulaştı). Bu yarış betikte Faz 18'den önce de vardı.
   - **Düzeltme:** betik artık 30 sn bekliyor.
3. **Üçüncü koşu:** 43/43, CSP 0. Ekran görüntüleri §3'teki iki görsel hatayı gösterdi.
4. **Dördüncü koşu:** düzeltmelerden sonra 43/43, CSP 0, beklenmeyen konsol hatası 0. Ekran görüntüleri kontrol edildi.

**HTTPS staging:** düzeltmelerden sonra dağıtıldı. Migration yok. İlk koşuda 44/44, CSP ihlali 0, beklenmeyen konsol hatası 0.

## 5. Bilinen sınırlar

- **Yalnızca metin dosyaları.** İkili dosyalar ve 1 MiB ya da 5000 satırı aşan dosyalar için blame yok; mesaj gösteriliyor.
- **Satır izleme git'in varsayılanı.** Satırların dosyalar arasında taşınması (`-C`, `-M`) izlenmiyor. Dosya yeniden adlandırmaları izleniyor.
- **↺ bağlantısının satırı yaklaşık.** Bağlantı, satırın o commit'teki numarasını kullanıyor; önceki hâlde satır başka bir yerde olabilir.
- **Önbellek süreç belleğinde.** API yeniden başlayınca boşalıyor. Sonuç commit ve yol için değişmediğinden eskimiyor.
- **Mailmap.** Yazar adları git'in varsayılanı gibi `.mailmap` ile eşleniyor; Tayyar kullanıcı hesabına bağlanmıyor.
