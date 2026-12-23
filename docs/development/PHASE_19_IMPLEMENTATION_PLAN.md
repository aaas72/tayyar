# Faz 19: Bahsetme (Mention) Uygulama Planı

> **Durum:** Onaylandı (2026-12-13: "Onaylıyorum, başla"), uygulandı ve onaylandı ([test raporu](PHASE_19_TEST_REPORT.md)) · **Tarih:** 2026-12-13 · **Onay:** Faz 18 onayı ve "#5'e geç"; öneri listesinin yeri ("İmlecin altında"), ayarın kapsamı ("Yalnızca e-postayı") ve takip ("Evet, katılımcı olur") 2026-12-13

Kaynak: GitHub issue #5, [ADR-070](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-070).

Issue, PR ve yorumlarda `@kullanıcı` yazınca o kişiye bildirim gider, metinde profil bağlantısı görünür, yazarken öneri listesi açılır.

## 1. Kararlar

| # | Karar | ADR-070 |
|---|---|---|
| 1 | Altı metin: issue ve PR açıklaması, issue ve PR yorumu, inceleme metni, satır yorumu | §1 |
| 2 | Tek ayrıştırıcı `@tayyar/shared`'da: kullanıcı adı kuralı, e-posta adresi ve kod/bağlantı içi sayılmaz | §2 |
| 3 | `mentions` tablosu: kaynak başına kişi bir kez; düzenlemede silinmez, yalnızca yeni eklenene bildirim | §3 |
| 4 | Yalnızca repoyu okuyabilen, aktif, yazar olmayan kişiye bildirim; okuyamayana sessizce yok | §4 |
| 5 | En çok 50 farklı kişi; fazlası `422 too_many_mentions` | §5 |
| 6 | Bahsedilen kişi katılımcı olur | §6 |
| 7 | Zil her zaman; yeni ayar yalnızca e-postayı belirler | §7 |
| 8 | Okuma yanıtlarında `mentions`; arayüz yalnızca bunlara bağlantı verir | §8 |
| 9 | Öneri ucu: rolü olan kişiler, en çok 8, göremeyen `404` | §9 |
| 10 | Liste imlecin altında; konum CSSOM ile, CSP değişmez | §10 |

## 2. Veritabanı

Migration `phase19_mentions`:

- `mentions`:
  - Kolonlar: `id`, `user_id`, `repository_id`, `issue_id` / `pull_request_id` (CHECK: tam biri), `issue_comment_id`, `pr_comment_id`, `review_id`, `review_comment_id` (en çok biri), `created_at`.
  - Her FK indeksli, `ON DELETE CASCADE`.
  - Kaynak ve kişi için benzersiz indeks.
- `notifications.type` CHECK listesine `issue.mentioned` ve `pull_request.mentioned` eklenir.
- `users.email_mentions boolean NOT NULL DEFAULT true`.

`tayyar_app` yetkileri DATABASE_DESIGN kurallarına göre verilir.

## 3. İş kalemleri

| ID | İş | Test |
|---|---|---|
| P19-01 | ADR-070, plan; DATABASE_DESIGN, SECURITY (öneri ucu), yol haritası, issue #5 | – |
| P19-02 | Paylaşılan: `extractMentions` (kod bloğu, satır içi kod, bağlantı, e-posta, büyük/küçük harf, 50 sınırı), yeni bildirim türleri, `mentionable` şeması | birim |
| P19-03 | Migration, `MentionService`: metinden kişileri bul, yeni olanları kaydet, okuyabilenlere bildir (aynı transaction'da); altı yazma yoluna bağlanır; katılımcılara eklenir; `email_mentions` | e2e: bildirim, kendinden bahsetme, düzenlemede yalnızca yeni kişi, yeniden ekleme, okuyamayan kişi (bildirim yok, hata yok), 51 kişi `422`, katılımcı olarak sonraki yorum bildirimi, e-posta ayarı, `db:drift` |
| P19-04 | Okuma yanıtlarında `mentions` (sayfa başına tek sorgu); öneri ucu `mentionable` | e2e: var olmayan ad listede yok; öneri yalnızca rolü olanlar, ADMIN/AUDITOR yok, göremeyen `404`, en çok 8 |
| P19-05 | Arayüz: Markdown'da `@ad` → `/<ad>` bağlantısı (yalnızca `mentions` içindekiler; kod ve bağlantı içinde değil); bildirim metinleri; ayarlarda e-posta seçeneği | bileşen testleri (XSS: `@<img…>` ve bağlantıya gömülü HTML; kod bloğu; e-posta adresi) |
| P19-06 | Arayüz: öneri listesi bileşeni (imleç konumu, ok tuşları, Enter, Esc, ekran okuyucu için `combobox`/`listbox`), altı metin alanına eklenir; `too_many_mentions` mesajı | bileşen testleri |
| P19-07 | Duman testi, test raporu, `PROJECT_STATUS` | duman testi, 0 CSP ihlali |

## 4. Çıkış kriterleri

| # | Kriter |
|---|---|
| M1 | Altı metnin hepsinde `@ad` yazılınca o kişiye zil bildirimi gider; e-posta ayara göre gider. Kod bloğunda, satır içi kodda, bağlantıda ve e-posta adresinde sayılmaz |
| M2 | Düzenlemede yalnızca yeni eklenen kişiye bildirim gider; çıkarılıp yeniden eklenen kişiye ikinci bildirim gitmez |
| M3 | Repoyu okuyamayan kişiye bildirim gitmez, yanıt erişimini belli etmez, öneri listesinde görünmez; kendinden bahsetmek bildirim üretmez |
| M4 | 50'den fazla farklı kişi `422 too_many_mentions`; metin kaydedilmez, arayüz mesaj gösterir |
| M5 | Bahsedilen kişi sonraki yorum, kapanma ve birleştirme bildirimlerini alır |
| M6 | Metinde yalnızca var olan kullanıcılar `/<ad>` bağlantısı olur; kullanıcı adı ve metin HTML/JS enjekte edemez (XSS testi) |
| M7 | `@` yazınca liste imlecin altında açılır, yalnızca repoda rolü olanları gösterir; klavyeyle kullanılır |
| M8 | Duman testinde bahsetme akışı; 0 CSP ihlali |

## 5. Riskler

- **Ayrıştırıcı ile Markdown'ın ayrışması:** sunucu remark kullanmıyor. Uç durumlar (ham HTML, iç içe listede kod) için ayrıştırıcıya Markdown örnekleriyle birim testi yazılır. Ayrıştıkları yerde arayüz bağlantı vermez.
- **İmleç konumu:** görünmez kopya yöntemi tarayıcılar arasında piksel farkı verebilir. Liste kaysa da çalışır; duman testinde masaüstü ve dar ekran kontrol edilir.
- **Okuma maliyeti:** her metin ayrıştırılır, kullanıcı adları sayfa başına tek sorguyla bulunur. Uzun yorum dizilerinde ölçülür.
