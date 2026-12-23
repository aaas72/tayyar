# Faz 6: Arayüz Tasarımı ve Pull Request Uygulama Planı

> **Durum:** Onaylandı, uygulanıyor · **Tarih:** 2026-12-06 · **Onay:** ürün sahibi (Faz 5 onayı: "yavaştan arayüz tasarımlarına da geçmek lazım")
> İlgili: [ADR-041](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-041) · [ADR-042](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-042) · [ADR-021](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-021) · [DATABASE_DESIGN §2.3–2.4, §3](../architecture/DATABASE_DESIGN.md) · [GIT_ENGINE_DESIGN §7, §9](../architecture/GIT_ENGINE_DESIGN.md) · [SECURITY_ARCHITECTURE §4.2](../architecture/SECURITY_ARCHITECTURE.md) · [DEVELOPMENT_ROADMAP](DEVELOPMENT_ROADMAP.md#faz-6-pull-request) · [PROJECT_STATUS](../PROJECT_STATUS.md)

Faz 6 iki parçadan oluşur. Önce ortak bir arayüz tasarım sistemi kurulur ve mevcut ekranlar ona taşınır. Sonra pull request akışı (oluşturma, inceleme isteği, sohbet, merge) ve uygulama içi bildirimler bu tasarımın üzerine yazılır. Satır yorumları, onay / değişiklik isteme ve branch koruma Faz 7'dedir.

## 1. Kararlar

| # | Karar | Kaynak |
|---|---|---|
| 1 | Bağımlılıksız, belirteç tabanlı tasarım sistemi; kendi ikon setimiz; açık/koyu tema sistem tercihine göre | ADR-041 §1–4 |
| 2 | GitHub'a benzer bilgi mimarisi (üst bar, repo başlığı ve sekmeleri, kutu listeler), kendi görsel kimliğiyle | ADR-041 §5 |
| 3 | WCAG 2.2 AA kontrast, klavye, `:focus-visible`; CSP değişmez, inline style yok | ADR-041 §7–8 |
| 4 | Aynı repo içinde branch → branch PR; taslak; tek açık PR (kaynak, hedef) | ADR-042 §1–2 |
| 5 | `refs/pull/N/head`; ref güncellemeleri tek serviste (push, branch API, merge) | ADR-042 §3–4 |
| 6 | Mergeability anında `merge-tree` ile; merge commit ve squash; head ve hedef için CAS | ADR-042 §6–7 |
| 7 | Doğrudan push ile hedefe ulaşan PR "merge edildi" olur | ADR-042 §4 |
| 8 | İzinler SECURITY §4.2 matrisinden; arşivli repoda yazma yok | ADR-042 §8 |
| 9 | Reviewer'lar DEVELOPER ve üstü, en fazla 10; sohbet yorumları Markdown | ADR-042 §9–10 |
| 10 | Bildirimler iş transaction'ında; okurken erişim kontrolü; 180 gün saklama | ADR-042 §11 |

## 2. Akışlar

**PR oluşturma:** Karşılaştır ekranı (`/compare/<hedef>...<kaynak>`) "Pull request aç" butonu gösterir. API kaynak ve hedefi çözer, ileride commit olmasını ve aynı çift için açık PR olmamasını kontrol eder, repo satırını kilitler, numarayı artırır, PR'ı, `opened` olayını, reviewer'ları ve bildirimleri yazar, `refs/pull/N/head`'i CAS ile oluşturur, audit `pull_request.created`.

**Push ile güncelleme:** post-receive → `RefUpdates.applied(repo, updates, actor)` → kaynak branch'i değişen açık PR'larda `head_sha`, `base_sha`, `refs/pull/N/head` ve `pushed` olayı; hedefe doğrudan push ile head'i içeren PR'lar `MERGED`; silinen kaynak/hedef için olay.

**Merge:** PR detayındaki merge kutusu: yöntem seçimi, düzenlenebilir commit mesajı, gösterilen head SHA. API advisory lock alır, kontrolleri yapar, `merge-tree` → `commit-tree` → `update-ref` (CAS), sonra tek transaction'da PR durumu, olay, bildirim, audit ve `RefUpdates` (diğer PR'lar için).

## 3. API yüzeyi

| Uç | Yetki | Açıklama |
|---|---|---|
| `GET /api/v1/repos/:ns/:repo/pulls?state=open\|closed\|all&page=` | `repository.read` | Liste (25'lik sayfa, yeni önce) ve açık/kapalı sayıları; diğer listelerle aynı `page` sayfalaması |
| `POST /api/v1/repos/:ns/:repo/pulls` | `pull_request.create` | `{title, body, source, target, draft}`; reviewer'lar oluşturduktan sonra `PUT …/reviewers` ile. Hatalar: `409 pull_request_exists`, `422 source_not_found` / `target_not_found` / `no_new_commits` / `no_common_history` |
| `GET /api/v1/repos/:ns/:repo/pulls/:number` | `repository.read` | Detay, mergeability, kullanıcının yapabilecekleri |
| `PATCH /api/v1/repos/:ns/:repo/pulls/:number` | yazar (hâlâ `pull_request.create` sahibiyse) veya `repository.settings` | Başlık, açıklama, taslak/hazır; audit yalnızca değişen alan adlarını yazar |
| `POST …/pulls/:number/close`, `…/reopen` | yazar (hâlâ `pull_request.create` sahibiyse) veya `pull_request.merge` | Kapat; yeniden aç (iki branch de var, kaynak hâlâ ileride, aynı çift için açık PR yok; head kaynak branch'e çekilir) |
| `POST …/pulls/:number/merge` | `pull_request.merge` | `{method: merge\|squash, expectedHeadOid, message?}` (`message` tam commit mesajıdır, ilk satır başlık; boşsa ADR-042 §7 varsayılanı). Hatalar: `409 head_changed`, `target_changed`, `merge_conflict` (+ `conflicts`), `pull_request_draft`, `pull_request_not_open`, `pull_request_merged`; `403` arşivli; `503` yazma dondurma. Detay yanıtında `mergeability` (`mergeable` / `conflict` / `blocked` + neden). Merge sonrası kaynak branch mevcut branch API'si ile (`DELETE …/branches/<ad>?expectedOid=<head>`) silinir ve geri yüklenir; PR zaman çizelgesine `branch_deleted` / `branch_restored` yazılır |
| `GET …/pulls/:number/commits`, `…/files` | `repository.read` | Commit listesi, diff (merge-base'den) |
| `GET …/pulls/:number/timeline` | `repository.read` | Olaylar ve yorumlar, zaman sırasıyla |
| `PUT …/pulls/:number/reviewers` | `pull_request.create` | `{usernames}`: reviewer listesinin tamamı. Hatalar: `422 reviewer_not_found` / `reviewer_not_allowed` (+ `usernames`), `reviewer_is_author`; `409 pull_request_not_open` |
| `POST …/pulls/:number/comments`; `PATCH`, `DELETE …/comments/:id` | `comment.create`; düzenleme yalnızca yazar, silme yazar veya `repository.settings` | Sohbet yorumları (`{body}`); silinmiş yoruma düzenleme/silme `409 comment_deleted` |
| `GET /api/v1/notifications?filter=unread\|all&page=`, `GET /api/v1/notifications/count` | oturum (PAT yok) | Bildirimler (25'lik sayfa), okunmamış sayısı; yalnızca hâlâ okunabilen repolar |
| `POST /api/v1/notifications/:id/read`, `POST /api/v1/notifications/read-all` | oturum | Okundu işaretleme |

## 4. İş kalemleri

| ID | İş | Test |
|---|---|---|
| P6-01 | ADR-041, ADR-042, plan, DATABASE_DESIGN ve yol haritası güncellemesi | – |
| P6-02 | Tasarım belirteçleri, ikon seti, temel bileşenler, üst bar (kullanıcı menüsü, "+" menüsü), düzenler | Bileşen testleri (erişilebilir ad, klavye, menü), kontrast kontrolü (belirteç çiftleri) |
| P6-03 | Mevcut ekranların taşınması: giriş/MFA, repolar, projeler, repo sayfaları, ayarlar, yönetim | Mevcut web testleri geçer; duman testi ekran görüntüleri (açık/koyu) |
| P6-04 | Migration: `pull_requests`, `pull_request_reviewers`, `pr_comments`, `pull_request_events`, `notifications` | `db:drift`, CHECK ve unique testleri |
| P6-05 | PR çekirdeği: oluştur, listele, detay, düzenle, kapat, yeniden aç, `refs/pull/N/head`, commit'ler, dosyalar | e2e: izinler (REPORTER, DEVELOPER, yabancı `404`), aynı çift ikinci açık PR `409`, ileride commit yok `422`, arşivli `403` |
| P6-06 | `RefUpdates`: push ile güncelleme, force push olayı, doğrudan push ile merge tespiti, branch silinmesi | e2e: gerçek `git push` sonrası PR head ve olaylar |
| P6-07 | Mergeability ve merge (merge commit, squash), CAS | e2e: çakışma dosya listesi, `head_changed`, eşzamanlı merge ve push (`target_changed`), merge commit parent'ları, squash tek parent, audit |
| P6-08 | Reviewer'lar, yorumlar, zaman çizelgesi, bildirimler API'si, temizlik işi | e2e: bildirim alıcıları, kendine bildirim yok, erişimi kalkan kullanıcıya gösterilmez, yorum düzenleme/silme yetkileri |
| P6-09 | Web: PR listesi, yeni PR (karşılaştır'dan), PR detayı (Sohbet / Commit'ler / Değişen dosyalar), merge kutusu, reviewer kenar çubuğu, bildirim zili ve sayfası | Bileşen testleri; XSS (başlık, yorum, commit mesajı) |
| P6-10 | Tarayıcı duman testi, Docker yığını, test raporu, dokümanlar | Duman testi: PR aç → yorum → reviewer bildirimi → merge → branch sil |

## 5. Tamamlanma kriterleri

| # | Kriter | Beklenen |
|---|---|---|
| F1 | Tasarım sistemi | Tüm ekranlar ortak bileşen ve belirteçleri kullanıyor; açık ve koyu temada belirteç çiftleri AA kontrastı sağlıyor; menüler klavyeyle çalışıyor; 0 CSP ihlali |
| F2 | PR oluşturma | Numara sırası eşzamanlı oluşturmada çakışmıyor; aynı çift için ikinci açık PR `409`; `refs/pull/N/head` doğru commit'te |
| F3 | Push ile güncelleme | Kaynak branch'e push PR head'ini ve ref'ini güncelliyor, force push işaretleniyor; hedefe doğrudan push ile içerilen PR `MERGED` |
| F4 | Merge | Merge commit (2 parent) ve squash (1 parent) doğru tree ile; yazar merge eden, committer platform; audit ve `pushed_at` push ile aynı |
| F5 | Eşzamanlılık (yol haritası çıkış kriteri) | Merge sırasında hedefe push → `409 target_changed`, ref değişmez; head değişmişse `409 head_changed`; iki eşzamanlı merge'den yalnızca biri başarılı |
| F6 | Çakışma | `409 merge_conflict` ve çakışan dosya listesi; detayda `conflict` durumu |
| F7 | İzinler | REPORTER PR açamaz/merge edemez ama yorum yapar; yabancı `404`; arşivli repo `403`; yazar olmayan DEVELOPER başlık değiştiremez |
| F8 | Bildirimler | Reviewer isteği, yorum ve merge doğru alıcılara; eylemi yapana yok; erişimi kalkan kullanıcı görmüyor; okundu işaretleme |
| F9 | Web | PR listesi, oluşturma, detay sekmeleri, merge kutusu, bildirimler; kullanıcı içeriği yalnızca metin veya sanitize Markdown |
| F10 | Mevcut testler | Faz 1–5 testleri geçer; yeni rotalar route kapsama testinde; CI yeşil |
