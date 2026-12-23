# Faz 21 Test Raporu: CODEOWNERS

> **Tarih:** 2026-12-14 · **Kapsam:** P21-01 – P21-08 ([plan](PHASE_21_IMPLEMENTATION_PLAN.md), [ADR-073](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-073), GitHub issue #8) · **Durum:** Ürün sahibi onayladı (2026-12-14: "Onaylıyorum, #20'deki sıradakine geç")

## 1. Özet

Repodaki `CODEOWNERS` dosyası dosyaların sahiplerini belirliyor. Sahipler PR'a otomatik inceleyen olarak ekleniyor. Dal korumasında açılabilen bir kural, değişen her dosya için sahiplerinden birinin onayını merge'ün şartı yapıyor.

- **Dosya:**
  - Aranan yerler sırayla `.tayyar/CODEOWNERS`, `.github/CODEOWNERS`, `CODEOWNERS`, `docs/CODEOWNERS`; ilk bulunan geçerli.
  - En çok 64 KiB ve 2 000 satır. Aşan dosyada hiçbir kural uygulanmıyor ve bu bir sorun olarak gösteriliyor.
  - Her zaman PR'ın **hedef dalından** okunuyor. PR, kendi değiştirdiği `CODEOWNERS` ile kuralı gevşetemiyor.
- **Desenler:** GitHub ile aynı kurallar; son eşleşen satır geçerli.
  - `*`, `**`, `?`, baştaki `/` (köke bağlı), sondaki `/` (dizin), `dizin/*` (yalnızca doğrudan çocuklar).
  - `\` kaçış ve `#` yorum destekleniyor.
  - `!` ve `[ ]` desteklenmiyor: satır atlanıyor ve sorun olarak gösteriliyor.
  - Ayrıştırıcı `@tayyar/shared` içinde (`parseCodeOwners`, `ruleFor`).
- **Sahipler:**
  - Yalnızca `@kullanıcıadı` kabul ediliyor. E-posta ve `@ekip/ad` "desteklenmeyen sahip" sayılıyor.
  - Sahip ancak bu depoda `review.approve` yetkisi olan etkin kullanıcıysa geçerli. Yetkisi olmayan ya da var olmayan kullanıcı inceleyen olarak eklenmiyor ve onayı sayılmıyor.
- **Otomatik inceleyen:** PR açılınca (taslak değilse), taslaktan çıkınca ve kaynak dala push gelince, değişen dosyaların sahipleri ekleniyor.
  - Yazar ve listede zaten olanlar eklenmiyor. Kimse listeden çıkarılmıyor. İnceleyen sınırı (`PULL_REVIEWER_MAX`) korunuyor.
  - İşaret: `pull_request_reviewers.is_code_owner`.
  - Zaman çizelgesi: `code_owners_requested` olayı. Aktörü platform: "Tayyar kod sahiplerinden inceleme istedi: …".
  - Audit kaydı `pull_request.code_owners_requested`: depo, PR numarası, kullanıcı adları. Dosya içeriği yok.
  - Bildirim: inceleme isteği (uygulama içi ve e-posta).
- **Merge kuralı (`require_code_owner_review`):** değişen her dosya için, yazar dışındaki sahiplerinden birinin geçerli onayı gerekiyor.
  - Onayın geçerliliği dal korumasındaki kurallara göre: eski onayı düşürme dahil, etkin kullanıcı, `review.approve` yetkisi.
  - Aynı sahiplere sahip dosyalar tek grup; gruptan bir onay yetiyor.
  - Yazar dışında sahibi olmayan dosya için onay aranmıyor.
  - Eksikse `409 merge_blocked` ve neden `code_owners`. Gereksinimlerde bekleyen gruplar var: sahipler, dosya sayısı, ilk 5 dosya.
  - Değişen dosya sayısı 3 000'i aşarsa denetim yapılamıyor (`too_many_files`) ve merge engelleniyor.
  - Birden çok kural eşleşiyorsa birinin istemesi yetiyor.
- **Uç noktalar (ikisi de `repository.read`; okuyamayan `404`):**
  - `GET /api/v1/repos/:ns/:repo/pulls/:number/code-owners`: dosyalar, sahipleri ve onay durumu.
  - `GET /api/v1/repos/:ns/:repo/code-owners?ref=`: dosyanın yolu ve sorunları, satır numarasıyla.
- **Git:** `diff --name-only -z --no-renames --no-ext-diff --no-textconv --end-of-options <base> <head>`.
  - Taşınan dosya eski ve yeni yoluyla sayılıyor.
  - Ayrıştırılmış dosya commit OID'ine, değişen yollar base/head çiftine göre bellekte önbellekleniyor (200 kayıt).
- **Arayüz:**
  - **Koruma formu:** "Kod sahiplerinin onayı gereksin" kutusu, kural özetinde "Kod sahibi onayı".
  - **Merge kutusu:** "Kod sahibi onayı bekleniyor: a veya b (n dosya: …)", "Kod sahipleri onayladı" ya da "denetlenemedi".
  - **İnceleyen listesi:** "kod sahibi" etiketi.
  - **Değişen dosyalar:** dosya başlığında "Kod sahibi: …"; onaylayanın yanında tik.
  - **`CODEOWNERS` görünümü:** sorunlar satır numarasıyla bir uyarı kutusunda. Başka bir dosya önce geliyorsa "Bu dosya kullanılmıyor".
  - Kullanıcı adları ve yollar her yerde yalnızca metin.
- **Modül:** yeni `CodeOwners` alt katmanı PullRequest ve RefUpdates'in altında; ikisi de onu çağırıyor. Kontrol ucu Repositories modülüne bağlı olduğu için ayrı bir modülde (`CodeOwnersApiModule`). Döngü yok.
- **Veritabanı:**
  - `protected_branches.require_code_owner_review` ve `pull_request_reviewers.is_code_owner` sütunları eklendi.
  - `pull_request_events.type` CHECK'ine `code_owners_requested` eklendi.
  - Tek migration.
- **Belgeler:** DATABASE_DESIGN, SYSTEM_ARCHITECTURE §5.2 (CodeOwners alt katmanı), SECURITY_ARCHITECTURE (kod sahipleri), GIT_ENGINE_DESIGN (komut tablosu).

Yeni npm bağımlılığı yok.

| Paket | Test | Sonuç |
|---|---|---|
| `packages/shared` (Faz 21: ayrıştırıcı ve desenler 19 test, koruma birleştirme testi güncellendi) | 407 | ✅ 407/407 |
| `apps/api` unit | 635 | ✅ 635/635 |
| `apps/api` e2e (gerçek PostgreSQL ve `git`; Faz 21: `code-owners` 7 test) | 740 | ✅ 738/738, 2 atlandı (67 dosya), ikinci koşu (§4) |
| `apps/runner` | 44 | ✅ 39/39, 5 atlandı (Docker'sız) |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `apps/web` (Faz 21: PR sayfası 4, uyarı kutusu 4, koruma formu 2 test güncellendi) | 457 | ✅ 457/457 |
| `pnpm lint`, `typecheck`, yasak API denetimi | – | ✅ temiz |
| Tarayıcı duman testi (geliştirme, Chrome; Faz 21 adımları eklendi) | 49 adım | ✅ 49/49, CSP ihlali 0, ikinci koşu (§4) |
| Tarayıcı duman testi (HTTPS staging) | 50 adım | ✅ 50/50, CSP ihlali 0, ilk koşu |
| `pnpm db:drift`, `pnpm build` | – | ✅ fark yok, derleme temiz |
| gitleaks (Faz 21 commit'leri ve dosyaları) | – | ✅ bulgu yok |

## 2. Çıkış kriterleri

| # | Kriter | Kanıt |
|---|---|---|
| T1 | Desen eşleştirme GitHub kurallarıyla aynı sonucu verir (son eşleşen satır geçerli); tablo tabanlı birim testleri | Shared: GitHub belgelerindeki örnek dosyanın tablosu (`*`, `*.js`, `*.go`, `/build/logs/`, `docs/*`, `apps/`, `/docs/`, `/scripts/`, `**/logs`, boş sahipli satır), son eşleşmenin kazanması, `\` kaçış, `#` yorum, `!` ve `[ ]` atlanması, büyük/küçük harf, boyut sınırı. 19 test |
| T2 | PR açılınca ve yeni commit gelince değişen dosyaların sahipleri reviewer olarak eklenir; yazar ve repoya erişimi olmayan kullanıcı eklenmez | e2e: açılışta iki sahip eklendi (`codeOwner: true`, isteyen yazar). REPORTER, erişimsiz kullanıcı, olmayan ad ve yazar eklenmedi. Olay aktörü `null`, bildirim yalnızca iki sahibe, audit kaydı var. Taslakta kimse eklenmedi; "hazır" olunca eklendi. Elle çıkarıldıktan sonra yeni bir push sahipleri yeniden ekledi; aynı dosyalara ikinci push kimseyi eklemedi (iki olay). Duman testi: PR açılınca DEVELOPER "kod sahibi" etiketiyle eklendi ve olay göründü |
| T3 | Kural açıkken kod sahibi onaylamadan merge `409 merge_blocked` ile reddedilir ve eksik sahipler adıyla listelenir; her dosya için sahiplerinden birinin onayı yeter | e2e: `reasons: ['code_owners']`, iki grup (bir `.ts` ve iki `.css` dosyası). Birinci sahibin onayından sonra yalnızca diğer grup kaldı. İkisi onaylayınca yeni bir commit onayları düşürdü, gruplar geri geldi. Yeniden onaylanınca merge `200`. Web ve duman testi: "Kod sahibi onayı bekleniyor: <ad> (1 dosya: xss.html)", onaydan sonra "Kod sahipleri onayladı" |
| T4 | `CODEOWNERS` hedef daldaki sürümden okunur; PR'ın değiştirdiği `CODEOWNERS` kuralı gevşetemez | e2e: PR, dosyayı `* @yazar` yaptı. Merge yine `409`, hedef dalın sahibi bekleniyor |
| T5 | Yazarın tek sahip olduğu dosya için sahip onayı aranmaz; genel onay kuralı geçerli kalır | e2e: yazarın sahip olduğu, sahipsiz ve geçersiz sahipli dosyalar: `codeOwners: { pending: [], unavailable: null }`, merge `200`. Gereken onay sayısı ayrı bir koşul olarak işliyor (duman testinde "1/1 onay" ve kod sahibi birlikte) |
| T6 | Değişen dosyalar sekmesinde dosyanın sahipleri ve onay durumu görünür | e2e: dosyalar ucunda sahipler ve `approved`. Web: başlıkta "Kod sahibi:" ve tikli onaylayan, `CODEOWNERS` yoksa etiket yok. Duman testi: `xss.html` başlığında DEVELOPER |
| T7 | `CODEOWNERS` görünümünde geçersiz satırlar ve kullanıcılar satır numarasıyla listelenir; metin olarak (XSS testi) | e2e: dört sorun (üç geçersiz sahip, bir `!` deseni) satır numarasıyla. 64 KiB'ı aşan dosya tek sorun. Web: beş sorun türünün metni, `<img onerror>` ve `<script>` metin olarak, öncelikli dosya uyarısı, temiz dosyada kutu yok. Duman testi: "Satır 3: Desteklenmeyen desen !gizli", "Satır 4: @yok-boyle-biri …", geçerli satır 2 listede yok |
| T8 | Yetki: okuyamayan `404`; audit kaydı var, metadata'da dosya içeriği yok | e2e: iki uçta yabancı `404`, olmayan ref `404`, geçersiz ref `400`. Audit metadata'sında depo, numara ve adlar var; dosya içeriği yok. Koruma kuralı audit'inde yeni alan var |
| T9 | Duman testinde kod sahibi akışı; 0 CSP ihlali | Geliştirmede 49/49, HTTPS staging'de 50/50; CSP ihlali 0 |

## 3. Duman testi adımları

ADMIN PR'ın yazarı, yeni DEVELOPER kod sahibi.

1. ADMIN, `main` dalına `.tayyar/CODEOWNERS` push etti: `*.html @<DEVELOPER>`, desteklenmeyen `!gizli` satırı ve var olmayan `@yok-boyle-biri`.
2. Dal koruma formunda "Kod sahiplerinin onayı gereksin" işaretlendi. Kural özetinde "Kod sahibi onayı" göründü.
3. `CODEOWNERS` dosyası açıldı. Üstteki uyarı kutusunda 3. ve 4. satırlar var, DEVELOPER'ın satırı yok.
4. PR açıldı (`xss.html`). DEVELOPER "kod sahibi" etiketiyle inceleyen listesine kendiliğinden eklendi. Zaman çizelgesinde "Tayyar kod sahiplerinden inceleme istedi: <DEVELOPER>" var. Merge kutusu hem "0/1 onay" hem bekleyen kod sahibini gösterdi.
5. DEVELOPER bildirimden PR'ı açtı. Merge kutusu onu kod sahibi olarak bekliyor; dosya başlığında "Kod sahibi: <DEVELOPER>".
6. DEVELOPER önerileri uyguladı (Faz 20 adımları), onayladı. Merge kutusunda "1/1 onay" ve "Kod sahipleri onayladı" var. Merge etti.

Ekran görüntüleri (açık ve koyu tema) kontrol edildi: uyarı kutusu, merge kutusu, inceleyen etiketi ve dosya başlığı düzgün görünüyor.

## 4. Başarısız koşular

**Tam e2e:**

1. **İlk koşu: 2 hata** (736 geçti), ikisi de `notification-email` dosyasında. E-posta kuyruğu bütün e2e dosyaları için ortak; test kuyruktan bir kez (en eski 20 satır) gönderiyordu.
   - Yeni `code-owners` testi aynı anda koşarken gönderilmeyen inceleme isteği e-postaları bıraktı. Bu satırlar bildirim testinin satırlarının önüne geçti; test kendi e-postasını bulamadı.
   - Dosya tek başına üç kez geçti.
   - Düzeltme: test artık kuyruk boşalana kadar gönderiyor (`drain`). Ürün kodu değişmedi.
2. **İkinci koşu: 738/738**, 2 atlandı.

**Geliştirme duman testi:**

1. **İlk koşu:** ekran görüntüsü klasörü olmadığı için üçüncü adımda durdu. Betik hatası değil; klasör oluşturuldu.
2. **İkinci koşu:** 49/49, CSP 0, beklenmeyen konsol hatası 0.

Smoke veritabanına (`tayyar_smoke`) Faz 21 migration'ı uygulandı. Sonra geliştirme yığını normal hâline döndürüldü.

**HTTPS staging:** dağıtımda `migrate` servisi migration'ı uyguladı. İlk koşuda 50/50, CSP ihlali 0, beklenmeyen konsol hatası 0.

## 5. Bilinen sınırlar ve bulgular

- **Duman testinde elle inceleyen ekleme adımı yok.** Yeni kullanıcı baştan etkin olduğu için PR açılınca kod sahibi olarak ekleniyor. Önceki "İnceleyen ekle" adımı bu yüzden otomatik eklemenin kontrolüne dönüştü. Elle ekleme e2e ve bileşen testlerinde kapsanıyor.
- **Ekip sahipleri yok.** `@kuruluş/ekip` ve e-posta sahipleri desteklenmiyor ve uyarı olarak gösteriliyor (ADR-073).
- **Elle çıkarılan sahip geri gelir.** Bir sonraki push'ta sahip yeniden ekleniyor; GitHub da böyle davranıyor.
- **Kural kapalıyken de sahipler ekleniyor.** Otomatik inceleyen için koruma kuralı gerekmiyor; kural yalnızca merge'ü etkiliyor.
- **Değişen dosya sınırı.** 3 000'den fazla dosya değişen PR'da sahipler denetlenemiyor ve kural açıksa merge engelleniyor. Bu durumda yalnızca ilk 3 000 dosyanın sahipleri inceleyen olarak ekleniyor.
- **Önbellek bellekte.** Tek API süreci için yeterli; birden çok süreçte her süreç kendi önbelleğini tutuyor. İçerik commit'e bağlı olduğu için eski veri riski yok.
- **Önceden var olan bulgu (düzeltilmedi, Faz 19'dan):** PR yorumu e-posta alıcıları okuma yetkisine göre süzülmüyor ([PROJECT_STATUS](../PROJECT_STATUS.md) "Açık konular").
