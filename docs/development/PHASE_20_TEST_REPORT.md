# Faz 20 Test Raporu: PR'da kod önerisi

> **Tarih:** 2026-12-13 · **Kapsam:** P20-01 – P20-08 ([plan](PHASE_20_IMPLEMENTATION_PLAN.md), [ADR-072](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-072), GitHub issue #7) · **Durum:** Ürün sahibi onayladı (2026-12-14: "Onaylıyorum, #20'deki sıradakine geç")

## 1. Özet

İnceleyen kişi satır yorumuna bir kod önerisi yazabiliyor. Yazma yetkisi olan kişi bu öneriyi tek tıkla kaynak dala commit olarak uygulayabiliyor. Birden fazla öneri tek commit'te toplu uygulanabiliyor.

- **Satır aralığı:**
  - Diff'te bir satırın `+` düğmesine basıldıktan sonra başka bir satırın `+` düğmesine Shift ile tıklanınca (klavyede Shift+Enter) yorum bir aralığa yayılıyor.
  - Aralık aynı bölümde (hunk) ve aynı tarafta olmalı, en çok 50 satır.
  - Sunucu bunu doğruluyor:
    - farklı bölüm ya da taraf `422 line_range_not_in_diff`;
    - ters sıra, tek satır ya da 51 satır `400`.
  - `review_comments.start_line` aralığın ilk satırını tutuyor. Yanıtlar kök yorumun aralığını kullanıyor.
  - Saklanan diff parçası (`diff_hunk`) artık aralığın tamamını ve öncesinden en çok 3 satırı içeriyor. Sınır 4 096'dan 65 536 karaktere çıktı.
- **Öneri bloğu:**
  - Yorumdaki tek bir ```` ```suggestion ```` (ya da `~~~suggestion`) bloğu öneri sayılıyor.
  - Ayrıştırıcı `@tayyar/shared` içinde (`extractSuggestion`, `splitSuggestion`); API ve web aynı kodu kullanıyor.
  - CommonMark çit kurallarına uyuyor: başka bir kod bloğunun içindeki `suggestion` sayılmıyor.
  - Birden fazla blok varsa öneri uygulanamıyor ("many").
  - Yalnızca yeni taraftaki satırlara yazılan öneri uygulanabiliyor.
- **"Öneri ekle":** satır yorumu formunda ve yanıt formunda var. Seçili satırların o anki içeriğini bir öneri bloğuna koyuyor. İçerikte üç ters tırnak varsa çit daha uzun açılıyor.
- **Gösterim:**
  - Öneri yorumun içinde küçük bir diff olarak görünüyor: değişen satırlar "−", yeni satırlar "+".
  - Metnin bloktan önceki ve sonraki kısmı Markdown olarak kalıyor. Hepsi yalnızca metin.
  - Durumlar: açık, uygulandı (commit bağlantısı ve uygulayan), eski (satırlar değişti), eski tarafta, PR kapalı, birden çok blok.
- **Uygulama:**
  - Uç nokta: `POST /api/v1/repos/:ns/:repo/pulls/:number/suggestions/apply` `{comments[1..20], message?, expectedHeadOid}`. `repository.push` gerekiyor; PR açık olmalı.
  - Satırların güncelliği: her öneri, yazıldığı commit'ten PR'ın head'ine kadar satır satır eşleniyor.
    - Aralıktaki bir satır değişmişse `409 suggestion_outdated` (hangi yorumlar olduğu yanıtta).
    - Dal ilerlemiş ama satırlar değişmemişse öneri kaymış yerine uygulanıyor.
  - Aynı satırlara dokunan iki öneri birlikte uygulanamıyor: `422 suggestions_overlap`.
  - Dosya UTF-8 metin değilse ya da çok büyükse `422 suggestion_not_text`.
  - Satır sonları (LF/CRLF), dosya sonundaki satır sonu ve BOM korunuyor.
- **Commit:**
  - Tarayıcıdan düzenlemeyle aynı yoldan yazılıyor (`WebCommitService`): dal koruması, secret taraması, yazma dondurması, `expectedHeadOid` ile CAS, push sonrası işler (CI, bildirim, PR olayı).
  - Yazar uygulayan kişi. Önerileri yazan diğer kişiler `Co-authored-by` satırlarında, her biri bir kez.
  - Varsayılan mesaj "Öneri uygulandı" ya da "n öneri uygulandı"; mesaj değiştirilebiliyor.
- **Sonrası (aynı veritabanı işleminde):**
  - Yorum "uygulandı" olarak işaretleniyor (`suggestion_applied_*`).
  - Thread çözülüyor.
  - Zaman çizelgesine `suggestions_applied` olayı ekleniyor.
  - Audit kaydı `pull_request.suggestions_applied` yazılıyor: yollar (en çok 20), sayı, commit. Öneri içeriği audit'te yok.
  - Aynı öneri ikinci kez `409 suggestion_applied`.
- **Toplu:** "Topluya ekle" öneriyi seçili listeye koyuyor. Sayfanın altındaki çubuk "n öneri seçili · Vazgeç · Önerileri commit et (n)" gösteriyor; hepsi tek commit'te uygulanıyor.
- **Modül:** yeni `Suggestions` alt katmanı WebEdit'in üstünde. WebEdit zaten PullRequests modülüne bağlı olduğu için bu iş PullRequests'in içine konmadı. Döngü yok.
- **Veritabanı:**
  - `review_comments` tablosuna `start_line` ve `suggestion_applied_commit_sha`, `suggestion_applied_by_id`, `suggestion_applied_at` sütunları eklendi.
  - CHECK'ler:
    - aralık 1 ≤ başlangıç < satır, en çok 50 satır, yalnızca kökte;
    - uygulama alanları üçü birlikte.
  - `pull_request_events.type` CHECK'ine `suggestions_applied` eklendi. `diff_hunk` sınırı 65 536.
  - İki migration.
- **Belgeler:** DATABASE_DESIGN, SYSTEM_ARCHITECTURE §5.2 (Suggestions alt katmanı), SECURITY_ARCHITECTURE (kod önerileri).

Yeni npm bağımlılığı yok.

| Paket | Test | Sonuç |
|---|---|---|
| `packages/shared` (Faz 20: ayrıştırıcı 7 test) | 388 | ✅ 388/388 |
| `apps/api` unit (Faz 20: metin uygulama 6, aralık eşleme ve parça 2) | 634 | ✅ 634/634 |
| `apps/api` e2e (gerçek PostgreSQL ve `git`; Faz 20: `suggestions` 6 test, şema 3 test, eski sınır testi güncellendi) | 733 | ✅ 731/731, 2 atlandı (66 dosya), ikinci koşu (§4) |
| `apps/runner` | 44 | ✅ 39/39, 5 atlandı (Docker'sız) |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `apps/web` (Faz 20: yardımcılar 4, PR sayfası 5) | 449 | ✅ 449/449 |
| `pnpm lint`, `typecheck`, yasak API denetimi | – | ✅ temiz |
| Tarayıcı duman testi (geliştirme, Chrome; Faz 20 adımları eklendi) | 47 adım | ✅ 47/47, CSP ihlali 0, dördüncü koşu (§4) |
| Tarayıcı duman testi (HTTPS staging) | 48 adım | ✅ 48/48, CSP ihlali 0, ilk koşu |
| `pnpm db:drift`, `pnpm build` | – | ✅ fark yok, derleme temiz |
| gitleaks (Faz 20 commit'leri) | – | ✅ bulgu yok |

## 2. Çıkış kriterleri

| # | Kriter | Kanıt |
|---|---|---|
| K1 | Satır yorumunda "Öneri ekle" seçili satırların (aralık dahil) içeriğiyle öneri bloğu açar | Web: Shift+tık ve Shift+Enter ile 1–3 ve 2–3 aralıkları seçildi, satırlar vurgulandı, "Öneri ekle" üç satırı bloğa koydu, inceleme `startLine: 1, line: 3` gönderdi. Eski tarafta Shift seçimi genişletmiyor ve "Öneri ekle" çıkmıyor. Yanıt formunda thread'in satırları. e2e: farklı bölüm `422`, ters, tek satır ve 51 satır `400`; aralık ve 3 satır öncesi saklandı. Duman testi: iki satırlık aralık, blokta iki satır |
| K2 | Öneri yorumda eski ve yeni satırlar olarak diff biçiminde, yalnızca metin olarak gösterilir (XSS testi) | Web: "−" satırları thread parçasından, "+" satırları bloktan. `<img onerror>`, `<script>` ve `</code>` metin olarak görünüyor; `script` ve `img[onerror]` öğesi yok. Bloktan önceki metin Markdown. Duman testi: `xss.html` satırları "−" tarafında metin, `window.__xss3` tanımsız |
| K3 | "Öneriyi uygula" kaynak dala tek commit yazar; mesaj düzenlenebilir, varsayılan "Öneri uygulandı"; dosya içeriği beklenen hâlde, satır sonları korunur | e2e: tek commit, ebeveyni önceki head, mesaj "Öneri uygulandı", dosyanın 40 satırı yerinde, yalnızca önerilen satır değişti. Düzenlenen mesaj ("İnceleme önerileri") commit'te. Unit: CRLF dosya CRLF kalıyor, dosya sonu satır sonu yoksa eklenmiyor, karışık satır sonları korunuyor, BOM korunuyor, boş öneri satırı siliyor. Web: varsayılan mesaj, istek gövdesi head ile |
| K4 | Birden fazla öneri tek commit'te toplu uygulanır | e2e: iki öneri (biri üç satırı ikiye indiren aralık) tek commit, `applied: 2`. Web: iki öneri topluya eklendi, çubuk "2 öneri seçili", mesaj "2 öneri uygulandı". Duman testi: inceleyenin iki önerisi çubuktan tek commit |
| K5 | Yalnızca kaynak dala yazma yetkisi olan uygulayabilir (REPORTER `403`, okuyamayan `404`); dal koruması ve secret taraması bu commit'e de uygulanır | e2e: REPORTER `403` (ve `canApply: false`), yabancı `404`. Kaynak dala MAINTAINER kuralı varken DEVELOPER `403 branch_protected`. AWS anahtarı içeren öneri `422 secret_detected`, değer yanıtta yok. Her ikisinde de head değişmedi |
| K6 | Commit'in yazarı uygulayan kişi, `Co-authored-by` satırında öneriyi yazan kişi | e2e (`git log` ile): yazar DEVELOPER, gövdede `Co-authored-by: <sahip> <e-posta>`. Kişi kendi önerisini uygularsa satır yok |
| K7 | Satırlar öneriden sonra değiştiyse öneri "güncel değil" görünür ve uygulama reddedilir; dal ilerlemiş ama satırlar değişmemişse uygulanır | e2e: başa satır eklenip 9. satır değişti. Aralık 5–7 → 6–8'e kaydı ve uygulandı. 9. satırdaki öneri `outdated`, birlikte uygulama `409 suggestion_outdated` ve yalnızca o yorumun kimliği; head değişmedi. 35. satıra yanıtla yazılan öneri 36. satıra kaymış olarak uygulandı |
| K8 | Uygulanan öneride "Uygulandı · commit"; thread çözülür; ikinci kez uygulanamaz; zaman çizelgesinde olay ve audit kaydı (içeriksiz) var | e2e: `state: applied`, commit ve uygulayan; thread çözüldü, çözen uygulayan; ikinci uygulama `409 suggestion_applied`; zaman çizelgesinde olay; audit'te depo, numara, commit, sayı ve yol var, içerik yok. Web: "uygulandı · kısa commit · kişi", commit bağlantısı; uygulama düğmeleri yok. Duman testi: iki olay, thread'ler "çözüldü", açılınca kutuda "uygulandı · commit" |
| K9 | Duman testinde öneri yazma ve uygulama akışı; 0 CSP ihlali | Geliştirmede 47/47, HTTPS staging'de 48/48; CSP ihlali 0 |

Ek e2e kontrolleri: kapalı PR'da öneri "closed" ve uygulama `409 pull_request_not_open`; head farklıysa `409 head_moved`; aynı kimlik iki kez `400`; olmayan yorum `404`; öneri olmayan yorum `422 suggestion_missing`; eski taraf `422 suggestion_old_side`; iki blok `422 suggestion_many`; çakışan iki öneri `422 suggestions_overlap`.

## 3. Duman testi adımları

ADMIN (PR'ın yazarı) Faz 6'da açtığı PR'a öneri yazıyor; DEVELOPER inceleyen.

1. ADMIN, Değişen dosyalar sekmesinde `xss.html`'in 1. satırının `+` düğmesine bastı, 2. satırın `+` düğmesine Shift ile tıkladı. Form "Yeni 1–2. satırlar" gösterdi, iki satır vurgulandı.
2. "Öneri ekle" iki satırı (`<img onerror>` ve `<script>`) bloğa koydu. Metin güvenli iki satırla değiştirildi, inceleme gönderildi.
3. Öneri kutusu satırın altında: "−" satırları metin olarak, "+" satırları yeni içerik. HTML işlenmedi.
4. DEVELOPER, thread'e yanıt verdikten sonra "Öneriyi uygula" ile varsayılan mesajla ("Öneri uygulandı") commit etti. Diff yeni satırları gösterdi.
5. DEVELOPER yeni 1. ve 2. satırlara birer öneri yazdı, ikisini "Topluya ekle" ile seçti. Çubuk "2 öneri seçili" gösterdi. "Önerileri commit et (2)" ve "2 öneri uygulandı" mesajıyla tek commit yazıldı.
6. Sohbet sekmesinde iki `suggestions_applied` olayı ve DEVELOPER'ın çözdüğü üç thread var. Biri açılınca kutuda "uygulandı · commit".
7. DEVELOPER PR'ı onayladı ve merge etti (önceki fazların adımları değişmeden geçti).

Ekran görüntüleri (açık ve koyu tema) kontrol edildi: kutu, düğmeler ve alt çubuk düzgün görünüyor.

## 4. Başarısız koşular

**Tam e2e:**

1. **İlk koşu: 1 hata** (727 geçti). `schema-phase7` "uzun diff parçasını reddeder" testi 4 097 karakterlik parçanın reddini bekliyordu. Faz 20 bu sınırı bilerek 65 536'ya çıkardı (ADR-072). Test yeni sınıra (65 537) güncellendi. Aralık ve uygulama CHECK'leri için üç test eklendi.
2. **İkinci koşu: 731/731**, 2 atlandı.

**Geliştirme duman testi:**

1. **İlk koşu:** toplu adımdan önce durdu. Commit formunun etiketi `Öneri commit'i` idi; betiğin `submit` yardımcısı etiketi tek tırnaklı bir dizgeye koyduğu için kesme işareti seçiciyi bozdu. Etiket "Öneri commit mesajı" oldu (bileşen, test, betik).
2. **İkinci koşu:** toplu commit başarılıydı ama kontrol yanlıştı. Diff hücresinin metni `+` işaretini de içeriyor; kontrol düzeltildi.
3. **Üçüncü koşu:** uygulanan öneri kutusu beklenirken durdu. Uygulama thread'i çözüyor; çözülmüş thread'ler kapalı başlıyor, bu yüzden kutu görünmüyordu. Bu beklenen davranış. Betik artık thread'lerin çözüldüğünü kontrol ediyor, birini açıp kutuya bakıyor.
4. **Dördüncü koşu:** etkinleştirme bağlantısının yeniden kullanımı adımında `429` aldı. Art arda koşular kimlik doğrulama hız sınırına takıldı; sınırın bir kısmı bellekte tutuluyor. API konteyneri yeniden başlatıldı.
5. **Beşinci koşu:** 47/47, CSP 0, beklenmeyen konsol hatası 0.

Smoke veritabanına (`tayyar_smoke`) iki Faz 20 migration'ı uygulandı. Sonra geliştirme yığını normal hâline döndürüldü.

**HTTPS staging:** dağıtımda `migrate` servisi migration'ları uyguladı. İlk koşuda 48/48, CSP ihlali 0, beklenmeyen konsol hatası 0.

## 5. Bilinen sınırlar ve bulgular

- **Yorum düzenleme formunda "Öneri ekle" yok.** Düğme yeni satır yorumunda ve yanıtta var. Var olan yorum düzenlenirken blok elle yazılabilir.
- **Uygulanan öneri kapalı görünür.** Uygulama thread'i çözdüğü için kutu "Göster" ile açılınca görünüyor.
- **Eski taraf.** Silinen satırlara öneri yazılabilir ama uygulanamaz ("eski tarafta").
- **Toplu liste sayfaya bağlı.** Seçim sekme değişince ya da sayfa yenilenince sıfırlanıyor. En çok 20 öneri seçilebiliyor; 21. öneri sessizce eklenmiyor.
- **Uygulandıktan sonra düzenleme.** Uygulanmış bir öneri düzenlenirse "uygulandı" işareti kalıyor; commit değişmiyor.
- **Önceden var olan bulgu (düzeltilmedi, Faz 19'dan):** PR yorumu e-posta alıcıları okuma yetkisine göre süzülmüyor ([PROJECT_STATUS](../PROJECT_STATUS.md) "Açık konular").
