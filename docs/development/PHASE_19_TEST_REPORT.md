# Faz 19 Test Raporu: @bahsetme

> **Tarih:** 2026-12-13 · **Kapsam:** P19-01 – P19-07 ([plan](PHASE_19_IMPLEMENTATION_PLAN.md), [ADR-070](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-070), GitHub issue #5) · **Durum:** Ürün sahibi onayladı (2026-12-13: "Onaylıyorum, #20'deki sıradakine geç")

## 1. Özet

Bir issue veya pull request metninde `@kullanıcı-adı` yazılınca o kişiye bildirim gidiyor ve ad, kişinin sayfasına bağlantı oluyor. `@` yazınca imlecin altında öneri listesi açılıyor.

- **Kaynaklar (altısı):** issue gövdesi, issue yorumu, PR gövdesi, PR yorumu, inceleme özeti, satır yorumu (yanıtlar dahil). Oluştururken ve düzenlerken çalışıyor.
- **Ayrıştırma (`@tayyar/shared`, `extractMentions`):**
  - Kod blokları, satır içi kod, bağlantılar ve otomatik bağlantılar atlanıyor.
  - `ayse@firma.com` gibi e-posta adresleri ad sayılmıyor.
  - Aynı ad bir kez sayılıyor. Büyük-küçük harf fark etmiyor.
- **Kime bildirim gidiyor:**
  - Yalnızca konuyu okuyabilen, etkin kullanıcılara (`IssueAccess.readers`).
  - Erişimi olmayan, askıdaki veya olmayan bir ad sessizce atlanıyor; yazana hata dönmüyor, yanıt aynı. Kimin var olduğu ya da erişimi olduğu sızmıyor.
  - Yazan kişi kendinden bahsederse bildirim yok.
  - Bir metinde adı geçen kişi o metin için "bahsetti" bildirimini alıyor; aynı metin için ayrıca "yorum yaptı" ya da "inceledi" bildirimi almıyor.
- **Düzenleme:**
  - Bildirilenler `mentions` tablosunda tutuluyor ve düzenlemede silinmiyor.
  - Yalnızca metne yeni giren adlar bildiriliyor. Çıkarılıp geri eklenen ad ikinci kez bildirilmiyor.
- **Sınır:** bir metinde 50'den fazla farklı ad `422 too_many_mentions`. Kontrol işlemden önce yapılıyor; metin kaydedilmiyor. Arayüz Türkçe mesaj gösteriyor.
- **Katılımcı:** bahsedilen kişi konunun katılımcısı oluyor; sonraki yorum, kapanma ve birleştirme bildirimlerini alıyor.
- **E-posta:**
  - Yeni ayar: Ayarlar → Bildirimler → "Benden bahsedildiğinde de e-posta gönder" (`users.email_mentions`, varsayılan açık). Genel e-posta ayarının altında; genel ayar kapalıyken pasif.
  - Zil bildirimi her zaman yazılıyor.
  - E-postada yapan kişi, başlık ve bağlantı var; metin yok.
- **Bağlantılar:**
  - Okuma yanıtlarında her metnin yanında `mentions` alanı var.
  - Eşleyiciler metindeki adları çıkarıyor. `MentionsInterceptor` yanıt başına tek sorguyla yalnızca var olan kullanıcıları bırakıyor.
  - Web, `@ad`'ı yalnızca bu listedeki adlar için ve yalnızca metin düğümlerinde `/<ad>` bağlantısına çeviriyor. Kod ve bağlantı içindekiler metin kalıyor.
- **Öneriler:**
  - Uç nokta: `GET /api/v1/repos/:ns/:repo/mentionable?q=`.
  - Erişim: `repository.read` gerekiyor; okuyamayan `404` alıyor. `api:read` token'ıyla da çalışıyor.
  - Adaylar: repo sahibi, katkıcılar ve proje üyeleri. Etkin olmalı ve hâlâ okuyabilmeli (`assignable`). Soran kişi listede yok.
  - ADMIN ve AUDITOR yalnızca sistem rolleriyle okuyorsa listede yok.
  - Eşleşme kullanıcı adının ya da görünen adın herhangi bir sözcüğünün başında, Türkçe küçük harfle. En fazla 8 sonuç.
- **Arayüz:**
  - `MentionTextarea` altı metin alanında ve düzenleme kutularında kullanılıyor. Merge commit mesajında kullanılmıyor.
  - `@` bir sözcüğün başındaysa liste imlecin altında açılıyor. Konum, metin kutusunun kopyası olan gizli bir div ile ölçülüyor ve CSSOM ile veriliyor; satır içi `style` niteliği yazılmıyor.
  - Klavye: oklar, Enter/Tab seçer, Esc kapatır (çevredeki formu etkilemiyor). Fare ile de seçilebiliyor.
  - Bildirim listesinde yeni tür için `@` simgesi ve "sizden bahsetti" metni var.
- **Veritabanı:**
  - `mentions` tablosu: kullanıcı, repo, konu (issue ya da PR) ve kaynak (yorum, inceleme, satır yorumu ya da gövde).
  - CHECK'ler: tek konu, en fazla bir kaynak, kaynak türü konuyla uyumlu, `source_id` tutarlı. `UNIQUE (source_id, user_id)`.
  - `users.email_mentions` sütunu. `notifications.type` CHECK'ine iki yeni tür eklendi.
- **Belgeler:** DATABASE_DESIGN §2.9, SYSTEM_ARCHITECTURE §5.2 (Mentions alt katmanı), SECURITY_ARCHITECTURE (bahsetmeler).

Audit kaydı yok: yorum ekleme ve düzenleme bugün de audit'e yazılmıyor (ADR-070 §11 buna göre düzeltilmişti). Yeni npm bağımlılığı yok.

| Paket | Test | Sonuç |
|---|---|---|
| `packages/shared` (Faz 19: ayrıştırıcı 5 test) | 381 | ✅ 381/381 |
| `apps/api` unit | 626 | ✅ 626/626 |
| `apps/api` e2e (gerçek PostgreSQL ve `git`; Faz 19: `mentions` 6 test, tercih testi güncellendi) | 724 | ✅ 722/722, 2 atlandı (65 dosya), üçüncü koşu (§4) |
| `apps/runner` | 44 | ✅ 39/39, 5 atlandı (Docker'sız) |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `apps/web` (Faz 19: Markdown bağlantıları 2, öneri kutusu 4, ayar 1) | 440 | ✅ 440/440 |
| `pnpm lint`, `typecheck`, yasak API denetimi | – | ✅ temiz |
| Tarayıcı duman testi (geliştirme, Chrome; Faz 19 adımları eklendi) | 45 adım | ✅ 45/45, CSP ihlali 0, ikinci koşu (§4) |
| Tarayıcı duman testi (HTTPS staging) | 46 adım | ✅ 46/46, CSP ihlali 0, ilk koşu |
| `pnpm db:drift`, `pnpm build` | – | ✅ fark yok, derleme temiz |
| gitleaks (Faz 19 commit'leri) | – | ✅ bulgu yok |

## 2. Çıkış kriterleri

| # | Kriter | Kanıt |
|---|---|---|
| M1 | Altı metnin hepsinde `@ad` yazılınca o kişiye zil bildirimi gider; e-posta ayara göre gider. Kod bloğunda, satır içi kodda, bağlantıda ve e-posta adresinde sayılmaz | e2e: issue gövdesi, issue yorumu, PR gövdesi, PR yorumu, inceleme özeti, satır yorumu ve yanıt; her birinde `*.mentioned` bildirimi. Kod bloğu, satır içi kod ve e-posta adresindeki adlara bildirim yok. Bahsetme e-postası kapalı kullanıcı zil bildirimini aldı, e-posta almadı; açık olan ikisini de aldı. Paylaşılan ayrıştırıcı testleri: kod, bağlantı, otomatik bağlantı, e-posta adresi, sözcük içi `@`. Duman testi: e-posta "sizden bahsetti", bağlantı var, metin yok |
| M2 | Düzenlemede yalnızca yeni eklenen kişiye bildirim gider; çıkarılıp yeniden eklenen kişiye ikinci bildirim gitmez | e2e: issue gövdesi üç kez düzenlendi (ad eklendi, hepsi silindi, geri eklendi): her kişiye tek bildirim. Yorum düzenlemesinde yalnızca yeni ad bildirildi. PR gövdesi ve satır yorumu yanıtının düzenlemesinde yalnızca yeni ad |
| M3 | Repoyu okuyamayan kişiye bildirim gitmez, yanıt erişimini belli etmez, öneri listesinde görünmez; kendinden bahsetmek bildirim üretmez | e2e: yabancıya ve askıdakine bildirim yok, istek yine `201`. Yazar kendinden bahsetti, bildirim yok. Öneriler: yalnızca rolü olanlar, soran yok, ADMIN yok; yabancı `404`, oturumsuz `401`, 65 karakterlik sorgu `400`. Duman testi: DEVELOPER, okuyamadığı repoda öneri istedi, `404` |
| M4 | 50'den fazla farklı kişi `422 too_many_mentions`; metin kaydedilmez, arayüz mesaj gösterir | e2e: 51 ad issue'da ve yorumda `422`, issue ve yorum sayısı değişmedi; tam 50 ad ve aynı adın 200 kez yazılması kabul edildi. Web: `too_many_mentions` için Türkçe mesaj (`lib/api.ts`) |
| M5 | Bahsedilen kişi sonraki yorum, kapanma ve birleştirme bildirimlerini alır | e2e: bahsedilen kişi sonraki yorumda "yorum yaptı", kendisinin adı geçen yorumda yalnızca "bahsetti", kapanışta "kapattı" aldı (issue ve PR). Birleştirme bildirimi aynı katılımcı listesini kullanıyor; e2e'de ayrıca birleştirme yapılmadı |
| M6 | Metinde yalnızca var olan kullanıcılar `/<ad>` bağlantısı olur; kullanıcı adı ve metin HTML/JS enjekte edemez (XSS testi) | e2e: yanıttaki `mentions` yalnızca var olan kullanıcıları içeriyor, uydurma ad yok. Web: listede olmayan ad metin kalıyor; kod ve bağlantı içindeki ad bağlantı olmuyor; `javascript:` ve `<img onerror>` içeren adlar listeye konsa bile bağlantı ya da öğe üretmiyor. Duman testi: yorumdaki `<img onerror>` metin, `window.__xss19` tanımsız |
| M7 | `@` yazınca liste imlecin altında açılır, yalnızca repoda rolü olanları gösterir; klavyeyle kullanılır | Web: oklar (başa sarma dahil), Enter, Esc (form etkilenmiyor), fare; kontrollü ve kontrolsüz alanlar; sözcük içinde ve e-posta adresinde istek gönderilmiyor; boş liste açılmıyor. Duman testi: gerçek klavye girişiyle `@` + adın başı; liste metin kutusunun içinde, imleç satırının altında; Enter adı ekledi |
| M8 | Duman testinde bahsetme akışı; 0 CSP ihlali | Geliştirmede 45/45, HTTPS staging'de 46/46; CSP ihlali 0 |

## 3. Duman testi adımları

ADMIN, Faz 11'de açtığı issue'ya yorum yazıyor; DEVELOPER bu reponun proje üyesi.

1. Yorum kutusuna gerçek klavye girişiyle `Bakar mısın @` ve DEVELOPER'ın adının ilk üç harfi yazıldı. Liste imlecin altında, kutunun içinde açıldı.
2. Oklarla DEVELOPER'a gelindi, Enter ile ad eklendi (`@ad ` ve boşluk), liste kapandı.
3. Yoruma `` `@kod` `` ve `<img onerror>` eklendi, gönderildi. Ad `/<ad>` bağlantısı oldu; `@kod` kod olarak kaldı; HTML işlenmedi.
4. DEVELOPER'a "sizden bahsetti" e-postası geldi: issue bağlantısı var, yorum metni yok.
5. DEVELOPER oturumunda bildirim listesinde "sizden bahsetti" var ve issue'ya gidiyor.
6. DEVELOPER, okuyamadığı ADMIN reposunda öneri istedi: `404`.

Ekran görüntüleri (açık ve koyu tema) kontrol edildi: liste yazılan satırın hemen altında; bağlantı, kod ve yorum düzgün görünüyor.

## 4. Başarısız koşular

**Tam e2e:** sayılar üçüncü koşudan.

1. **İlk koşu: 1 hata** (721 geçti). `email.e2e` "geçici ret (4xx) bir dakika sonra yeniden denenir" testi.
   - **Neden:** test, sahte SMTP sunucusuna "sonraki postayı 451 ile reddet" diyor ve kuyruğu gönderiyor. Kuyrukta `scheduler.e2e`'nin bıraktığı 40 günlük bir PENDING satır vardı: o dosya temizlik işini test etmek için bu satırı oluşturuyor, kuyruk kilidini almıyor ve satırı silmiyor. Gönderici önce bu satırı aldı, 451 reddi ona denk geldi; testin kendi postası gönderildi. Faz 12'den kalan bir yarış; Faz 19 koduyla ilgisi yok.
   - **Düzeltme:** `scheduler.e2e`'deki satırların gönderim zamanı artık gelecekte (temizlik işi `created_at`'e bakıyor, kontrol değişmedi) ve test sonunda siliniyor. Test DB'deki artık satır silindi. İki dosya birlikte 18/18 geçti.
2. **İkinci koşu: 1 hata** (721 geçti). `alerts` "30 dakikadan eski yazma dondurması uyarı açar" testi.
   - **Neden:** Faz 18'de açık konu olarak kaydedilen test veritabanının büyümesi. Bir uyarı her aktif ADMIN'e e-posta kuyruğa yazıyor; test DB'de 1.247 aktif ADMIN birikmişti (Faz 18'de 1.048). Bu kez 5 sn'lik veritabanı işlem sınırı aşıldı.
   - **Yapılan:** test veritabanı (`tayyar_test`, yalnızca test verisi) silindi; e2e kurulumu onu ADR-054'teki gibi yeniden oluşturdu ve migration'ları uyguladı. Kod ya da test değişmedi.
   - **Kök neden hâlâ açık:** veritabanı yine büyüyecek. Kalıcı çözüm önerisi (her tam koşunun başında test DB'yi sıfırlamak) ADR-054'e ek bir karar gerektiriyor; ürün sahibinin onayına bırakıldı ([PROJECT_STATUS](../PROJECT_STATUS.md) "Açık konular").
3. **Üçüncü koşu: 722/722**, 2 atlandı.

**Geliştirme duman testi:**

1. **İlk koşu:** 11 adımdan sonra, öneri listesinin konum kontrolünde durdu. Kontrol, listede `style` niteliği olmamasını da istiyordu. Oysa CSSOM ile verilen konum (`style.setProperty`) DOM'da `style` niteliği olarak görünür; CSP bunu engellemez, proje kuralı da buna izin veriyor. Hata betikteydi; kontrol artık yalnızca konumu ölçüyor, CSP ihlalleri zaten koşu sonunda sayılıyor.
2. **İkinci koşu:** 45/45, CSP 0, beklenmeyen konsol hatası 0.

Smoke veritabanına (`tayyar_smoke`) Faz 19 migration'ı uygulandı; sonra geliştirme yığını normal hâline döndürüldü.

**HTTPS staging:** dağıtımda `migrate` servisi migration'ı uyguladı. İlk koşuda 46/46, CSP ihlali 0, beklenmeyen konsol hatası 0.

## 5. Bilinen sınırlar ve bulgular

- **Önceden var olan bulgu (düzeltilmedi):** PR yorumu bildiriminin alıcıları (yazar, reviewer'lar, önceki yorumcular) e-posta için okuma yetkisine göre süzülmüyor. Erişimi sonradan kaldırılan biri yorum e-postası alabilir; e-postada metin yok, başlık var. Uygulama içi liste okurken erişimi zaten kontrol ediyor. Bahsetme bildirimleri süzülüyor. Ayrı bir iş olarak önerilir.
- **Ekip bahsetme yok.** `@proje` ya da `@ekip` bir grup bildirimi değil; yalnızca kullanıcı adları.
- **Silinen metin.** Yorum silinince bahsetme satırları kalıyor (bildirim zaten gitti); yanıtta `mentions` boş.
- **Görünen ad bağlantı değil.** Bağlantı metni yazıldığı gibi (`@Ayse-K`), adres küçük harfli kullanıcı adı.
- **Öneri listesi 8 kişi.** Daha fazlası için adın devamı yazılmalı.
- **Commit mesajları ve release notları** bahsetme kaynağı değil.
