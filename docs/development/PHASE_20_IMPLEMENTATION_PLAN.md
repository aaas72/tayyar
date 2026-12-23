# Faz 20: PR'da Kod Önerisi Uygulama Planı

> **Durum:** Tamamlandı ve onaylandı (2026-12-14: "Onaylıyorum, #20'deki sıradakine geç"; [test raporu](PHASE_20_TEST_REPORT.md)); plan onayı 2026-12-13: "Onaylıyorum, başla" · **Tarih:** 2026-12-13 · **Onay:** Faz 19 onayı ve "#20'deki sıradakine geç"; görünüm ("Kutuda diff + altta düğmeler"), satır aralığı ("Satır aralığı da seçilebilsin") ve uygulanınca ("Otomatik çözüldü olsun") 2026-12-13

Kaynak: GitHub issue #7, [ADR-072](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-072).

Reviewer, satır yorumunda ```` ```suggestion ```` bloğuyla satırın (ya da satır aralığının) nasıl olması gerektiğini yazar. Kaynak dala yazabilen kişi "Öneriyi uygula" ile bunu tek tıkla commit eder; birden çok öneri tek commit'te toplu uygulanabilir.

## 1. Kararlar

| # | Karar | ADR-072 |
|---|---|---|
| 1 | Satır yorumu aralık olabilir (`start_line`, en fazla 50 satır, aynı taraf ve aynı hunk); yanıtlar kökün aralığını kullanır | §1 |
| 2 | Öneri = yorumda tek ```` ```suggestion ```` bloğu; yalnızca yeni taraf; birden fazla blok uygulanamaz | §2 |
| 3 | "Önerilen değişiklik" kutusu: eski satırlar kırmızı, yeni satırlar yeşil; altta "Öneriyi uygula" ve "Topluya ekle"; toplu seçimde alt çubuk | §3 |
| 4 | Uygulama: satırlar yorumdan bu yana değiştiyse `409 suggestion_outdated`; değişmediyse kaymış konuma uygulanır; çakışma `422`; satır sonları korunur | §4 |
| 5 | Tek commit, ADR-067 yolundan: dal koruması, secret taraması, CAS, ref olayları; yazar uygulayan, öneri yazarları `Co-authored-by` | §5 |
| 6 | Yetki `repository.push`; açık PR; `viewer.canApply` | §6 |
| 7 | Uygulanınca yorum işaretlenir, thread otomatik çözülür, zaman çizelgesine olay düşer | §7 |
| 8 | `Suggestions` alt katmanı WebEdit ve PullRequests'in üstünde (döngü yok) | §8 |
| 9 | Audit `pull_request.suggestions_applied` (yollar, sayı, commit; içerik yok) | §9 |
| 10 | Toplu en fazla 20 öneri; her öneri tek dosyanın tek aralığı | §10 |

## 2. Veritabanı

Migration `phase20_suggestions`:

- `review_comments`:
  - `start_line integer NULL`; CHECK: `start_line IS NULL OR (start_line >= 1 AND start_line < line AND line - start_line < 50)`; yanıtlarda boş (aralık kökte).
  - `suggestion_applied_commit_sha text NULL`, `suggestion_applied_by_id uuid NULL REFERENCES users ON DELETE RESTRICT`, `suggestion_applied_at timestamptz NULL`; CHECK: üçü birlikte dolu ya da boş.
- `pull_request_events.type` CHECK listesine `suggestions_applied`.

## 3. İş kalemleri

| ID | İş | Test |
|---|---|---|
| P20-01 | ADR-072, plan; DATABASE_DESIGN (kolonlar), SYSTEM_ARCHITECTURE §5.2 (Suggestions), SECURITY (uygulama ucu), yol haritası, issue #7 | – |
| P20-02 | Paylaşılan: `extractSuggestion` (çit türleri ve uzunlukları, bilgi dizesi tam `suggestion`, birden fazla blok, boş blok, CRLF), aralık ve uygulama şemaları, sınırlar | birim |
| P20-03 | Migration; satır yorumu aralığı: oluşturma doğrulaması (iki uç aynı hunk ve taraf, 50 satır), `diff_hunk` aralığı kapsar, okuma yanıtında `startLine` ve güncel aralık | e2e: aralıklı yorum; farklı hunk, eski/yeni taraf karışık, 51 satır, ters sıra reddedilir; push sonrası kayan aralık |
| P20-04 | Uygulama çekirdeği (saf fonksiyon): metne aralık değiştirmeleri uygular, LF/CRLF ve son yeni satırı korur, çakışmayı bulur | birim (boş öneri = silme, son satır, tek satırlık dosya, CRLF, sonda yeni satır yok) |
| P20-05 | `Suggestions` modülü ve uç: yetki, açık PR, CAS, satır eşleme ile güncellik, commit (WebCommitService'e iç giriş: değişiklikler + co-author), işaretleme, thread çözme, olay, audit; okuma yanıtına `suggestion` alanı (`applicable`, neden, `appliedCommit`, `viewer.canApply`) | e2e: tek ve toplu uygulama, dosya içeriği ve commit yazarı/co-author, ilerlemiş dalda kayma, değişen satırda `409`, ikinci kez `409`, çakışma `422`, REPORTER `403`, yabancı `404`, kapalı PR, korunan dal kuralı, secret içeren öneri reddi, `head_moved` |
| P20-06 | Arayüz: diff'te Shift ile aralık seçimi; satır yorumu formunda "Öneri ekle" (seçili satırların içeriğiyle blok açar; yanıt formunda da) | bileşen testleri |
| P20-07 | Arayüz: öneri kutusu (eski/yeni satırlar metin olarak), "Öneriyi uygula" (mesaj düzenlenebilir), "Topluya ekle", alt çubuk, durumlar (uygulandı, güncel değil, birden fazla öneri), hata mesajları; zaman çizelgesi olayı | bileşen testleri (XSS: öneride `<img onerror>` ve `</code>`) |
| P20-08 | Duman testi, test raporu, `PROJECT_STATUS` | duman testi, 0 CSP ihlali |

## 4. Çıkış kriterleri

| # | Kriter |
|---|---|
| K1 | Satır yorumunda "Öneri ekle" seçili satırların (aralık dahil) içeriğiyle öneri bloğu açar |
| K2 | Öneri yorumda eski ve yeni satırlar olarak diff biçiminde, yalnızca metin olarak gösterilir (XSS testi) |
| K3 | "Öneriyi uygula" kaynak dala tek commit yazar; mesaj düzenlenebilir, varsayılan "Öneri uygulandı"; dosya içeriği beklenen hâlde, satır sonları korunur |
| K4 | Birden fazla öneri tek commit'te toplu uygulanır |
| K5 | Yalnızca kaynak dala yazma yetkisi olan uygulayabilir (REPORTER `403`, okuyamayan `404`); dal koruması ve secret taraması bu commit'e de uygulanır |
| K6 | Commit'in yazarı uygulayan kişi, `Co-authored-by` satırında öneriyi yazan kişi |
| K7 | Satırlar öneriden sonra değiştiyse öneri "güncel değil" görünür ve uygulama reddedilir; dal ilerlemiş ama satırlar değişmemişse uygulanır |
| K8 | Uygulanan öneride "Uygulandı · commit"; thread çözülür; ikinci kez uygulanamaz; zaman çizelgesinde olay ve audit kaydı (içeriksiz) var |
| K9 | Duman testinde öneri yazma ve uygulama akışı; 0 CSP ihlali |

## 5. Riskler

- **Konum eşleme maliyeti:** her öneri için yorum commit'inden head'e diff gerekir. ADR-043 §14'teki diff sınırı aynen geçerli; aynı dosya ve commit çiftleri tek diff'le hesaplanır.
- **Aralık seçimi arayüzü:** Shift+tık klavyeyle de yapılabilmeli (satır düğmesine odaklanıp Shift+Enter). Bileşen testinde ve duman testinde denenir.
- **Satır sonları ve kodlama:** CRLF dosyalar, sonda yeni satır olmayan dosyalar ve UTF-8 olmayan dosyalar birim testlerle kapsanır; UTF-8 olmayan dosyaya öneri uygulanmaz.
- **WebCommitService'e iç giriş:** mevcut web commit davranışı değişmemeli; Faz 16 e2e'leri tam koşuda tekrar çalışır.
