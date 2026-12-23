# Faz 6 Test Raporu: Arayüz Tasarımı ve Pull Request

> **Tarih:** 2026-12-06 · **Kapsam:** P6-01 – P6-10 ([plan](PHASE_6_IMPLEMENTATION_PLAN.md), [ADR-041](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-041), [ADR-042](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-042), [ADR-021](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-021)) · **Durum:** Ürün sahibi onayı bekliyor. Faz 7'ye geçilmedi.

## 1. Özet

Faz 6 kapsamının tamamı uygulandı ve test edildi.

- **Tasarım sistemi (ADR-041):** Bağımlılıksız, CSS değişkeni tabanlı belirteçler (açık/koyu tema), kendi SVG ikon setimiz, `components/ui/` bileşenleri, üst bar, repo başlığı ve sekmeleri. Faz 2–5 ekranlarının tamamı bu bileşenlere taşındı; ham renk sınıfı, `style` ve `dangerouslySetInnerHTML` yok.
- **Pull request (ADR-042):** Aynı repo içinde branch'ten branch'e PR: oluşturma, liste, detay, başlık/açıklama düzenleme, taslak ve "incelemeye hazır", kapatma ve yeniden açma, `refs/pull/N/head`.
- **Push ile güncelleme:** Post-receive, branch API'si ve web merge'i aynı `RefUpdates` servisini çağırıyor. Kaynak branch'e push PR'ı güncelliyor (force push işaretleniyor). Hedefe doğrudan push PR'ın head'ini içeriyorsa PR "merge edildi" oluyor. Branch silinmesi ve geri gelmesi zaman çizelgesine yazılıyor.
- **Merge (ADR-021):** Merge commit veya squash, worktree olmadan (`merge-tree --write-tree` → `commit-tree` → CAS ile `update-ref`), repo advisory lock'u ve satır kilidi altında. Yazar merge eden kullanıcı, committer platform. Çakışmada dosya listesi. Head veya hedef değiştiyse `409`. Audit push ile aynı biçimde.
- **Sohbet:** Reviewer'lar (en çok 10; repoda inceleme yetkisi olan aktif kullanıcılar), Markdown yorumlar (düzenleme yalnızca yazar, silme yazar veya `repository.settings`, yumuşak silme), olaylar ve yorumlardan oluşan zaman çizelgesi.
- **Bildirimler:** Reviewer isteği, yorum, kapatma, merge. İş transaction'ında yazılıyor, eylemi yapan kendine almıyor. Liste ve sayaç her okumada repo erişimini yeniden kontrol ediyor. Okunmuş bildirimler 180 gün sonra siliniyor. Üst barda zil, `/notifications` sayfası.
- **Web:** PR listesi, karşılaştır sayfasından PR açma, PR sayfası (Sohbet / Commit'ler / Değişen dosyalar), merge kutusu, reviewer kenar çubuğu, merge sonrası branch silme ve geri yükleme.

Tek migration: `20261206144300_phase6_pull_requests` (`pnpm db:drift`: "No difference detected"). Yeni npm bağımlılığı yok. `notifications` ayrılmış ad listesine eklendi (`/notifications` sayfasıyla çakışmasın diye).

| Paket | Test | Sonuç |
|---|---|---|
| `scripts` (yasak API denetleyicisi) | 6 | ✅ 6/6 |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `packages/shared` (Faz 6: +14) | 96 | ✅ 96/96 |
| `apps/api` unit (Faz 6: +34) | 340 | ✅ 340/340 |
| `apps/api` e2e (gerçek PostgreSQL 18, gerçek `git`; Faz 6: +76) | 384 | ✅ 384/384 |
| `apps/web` (Faz 6: +96) | 204 | ✅ 204/204 |
| Tarayıcı duman testi (`apps/web/scripts/ui-smoke.mjs`, Chrome, production build) | 23 adım | ✅ (bkz. §4) |
| Docker yığını (`docker compose --profile full`, nginx ve gerçek `sshd`) | 24 adım | ✅ (bkz. §5) |

`pnpm lint` (yasak API kontrolü dahil), `pnpm typecheck`, `pnpm db:drift` ve `pnpm build` temiz.

```bash
pnpm db:up && pnpm db:migrate
pnpm lint && pnpm test && pnpm test:e2e && pnpm build
```

## 2. Tamamlanma kriterleri (F1–F10) ve testler

Yeni e2e dosyaları `apps/api/test/` altında: `schema-phase6` (32), `pulls` (16), `pull-ref-updates` (7, gerçek HTTPS push), `pull-merge` (11), `pull-conversation` (9), `scheduler` (+1).

| # | Kriter | Kanıt | Sonuç |
|---|---|---|---|
| F1 | Tasarım sistemi | `apps/web`: 48 kontrast testi (23 metin/zemin çifti × açık/koyu, WCAG AA), 24 bileşen testi (menü Escape ve odak dönüşü, dışarı tıklama, `aria-current`, Alert rolleri…), 7 üst bar testi. Tüm ekranlar `components/ui`'dan; ham palet sınıfı ve inline stil taraması boş. Tarayıcı duman testinde 0 CSP ihlali, açık/koyu ekran görüntüleri | ✅ |
| F2 | PR oluşturma | `pulls`: 5 eşzamanlı oluşturmada numaralar 2–6, çakışma yok; aynı çift için ikinci açık PR `409 pull_request_exists`; `refs/pull/N/head` head commit'te; `422` kaynak/hedef yok, ortak geçmiş yok, yeni commit yok. `schema-phase6`: tek açık PR unique'i, numara ve SHA CHECK'leri | ✅ |
| F3 | Push ile güncelleme | `pull-ref-updates` (gerçek `git push`): head, merge base, `refs/pull/N/head` ve `pushed` olayı; force push `forced: true`; hedefe doğrudan push ile `MERGED` (yöntem boş, merge eden = push eden, audit `via: push`); aynı push'ta kaynak ve hedef birlikte → önce güncelleme sonra merge; silinip yeniden push edilen kaynak; branch API'siyle silinen kaynak/hedef. Docker yığını: SSH push PR'ı güncelliyor | ✅ |
| F4 | Merge | `pull-merge`: merge commit parent'ları (hedef, head), birleşik tree, yazar = merge eden, committer = `Tayyar <noreply@…>`, varsayılan mesaj; squash tek parent, head ile aynı tree, commit listeli mesaj; düzenlenmiş mesaj korunuyor; audit `pull_request.merged` + `git.push` (transport `web`, ref ve eski/yeni oid), `pushed_at` | ✅ |
| F5 | Eşzamanlılık | `pull-merge`: merge sırasında hedefe yazılan commit → `409 target_changed`, araya giren commit yerinde kalıyor, yeniden deneme başarılı; eski head → `409 head_changed`; PR'ın bilmediği kaynak hareketi → `409 head_changed`; iki eşzamanlı merge'den biri `200`, diğeri `409`, tek audit kaydı | ✅ |
| F6 | Çakışma | `pull-merge`: detayda `conflict` ve `["shared.txt"]`; merge `409 merge_conflict` + `conflicts`, hedef değişmiyor, PR açık kalıyor. `git-writer.spec`: boşluk ve satır sonu içeren dosya adları (`-z`) | ✅ |
| F7 | İzinler | `pulls`: REPORTER PR açamıyor (`403`), yazar olmayan DEVELOPER başlık değiştiremiyor, yabancı her uçta `404`, ADMIN sistem rolüyle okuyor ama yazamıyor, arşivli repo `403`, PAT scope'ları. `pull-merge`: REPORTER merge edemiyor, yabancı `404`, arşiv `403`, taslak/kapalı/merge edilmiş `409`. `pull-conversation`: REPORTER yorum yapıyor; yorumu yalnızca yazar düzenliyor; yazar veya `repository.settings` siliyor; reviewer olarak REPORTER, yabancı, ADMIN (override sayılmaz) ve yazar reddediliyor | ✅ |
| F8 | Bildirimler | `pull-conversation`: reviewer isteği yalnızca eklenen reviewer'a; yorum yazar, reviewer'lar ve önceki yorumculara; kapatma ve merge yazar ve reviewer'lara; eylemi yapan hiçbirini almıyor; erişimi kalkan kullanıcıda liste ve sayaç boş, erişim dönünce geri geliyor; silinen repo gizleniyor; okundu, tümü okundu, başkasının bildirimi `404`; PAT ile erişim yok. `scheduler`: 180 günden eski okunmuş bildirimler siliniyor, okunmamışlar kalıyor | ✅ |
| F9 | Web | `pulls.test.tsx` (13) ve `notifications.test.tsx` (4): liste, oluşturma formu (yalnızca iki branch arasında ve yetkiyle), detay sekmeleri, merge kutusu (yöntem, mesaj, `expectedHeadOid`, `head_changed` mesajı, çakışan dosyalar), taslağı hazır işaretleme, yetkiye göre gizlenen kontroller, onaylı yorum silme, reviewer çıkarma, branch silme (`expectedOid`) ve geri yükleme, zil ve bildirim sayfası. XSS: başlık, açıklama (ham HTML, `javascript:` bağlantı), yorum, olay metni, commit mesajı, bildirim başlığı, çakışan dosya adı yalnızca metin veya sanitize Markdown. Tarayıcı duman testi: gerçek CSP altında aynı akış | ✅ |
| F10 | Mevcut testler | Faz 1–5 testlerinin tamamı geçiyor; `PullRequestsController`'ın 14 rotası route kapsama testinde (B10); CI yeşil (bkz. §7) | ✅ |

## 3. Mutasyon kontrolleri

Kritik kontroller bilerek bozuldu, ilgili e2e dosyası çalıştırıldı, kod geri alındı (geçici betikle; betik commit'lenmedi):

| # | Bozulan kontrol | Yakalayan test |
|---|---|---|
| M1 | Merge'de beklenen head karşılaştırması kaldırıldı | `pull-merge` › head_changed |
| M2 | Merge'de `update-ref` CAS sonucu yok sayıldı, güncel değer kullanıldı | `pull-merge` › target_changed |
| M3 | Eylemi yapan kendine bildirim alıyor | `pull-conversation` › yorum bildirimleri; kapatma ve merge bildirimleri |
| M4 | Bildirim listesinde erişim filtresi kaldırıldı | `pull-conversation` › erişimi kalkan kullanıcı; silinen repo |
| M5 | Force push bayrağı hep `false` | `pull-ref-updates` › force push |
| M6 | Herkes yorumu düzenleyebiliyor | `pull-conversation` › düzenleme ve silme yetkileri |
| M7 | Reviewer için inceleme yetkisi aranmıyor | `pull-conversation` › reviewer reddi |

7/7 yakalandı.

## 4. Tarayıcı duman testi (P6-10)

`apps/web/scripts/ui-smoke.mjs`, Chrome (headless), production build (`next start`), gerçek nonce CSP. Faz 2–5 adımlarına ek olarak:

1. ADMIN karşılaştır sayfasından PR açıyor; başlıkta ve açıklamada XSS yükü (`<img onerror>`, `<script>`, `javascript:` bağlantı) metin olarak görünüyor, çalışmıyor.
2. Yeni kullanıcı (proje DEVELOPER'ı) reviewer olarak ekleniyor; Markdown yorum (kalın metin) işleniyor; zaman çizelgesinde reviewer isteği; PR listesinde görünüyor.
3. Reviewer giriş yapınca zilde okunmamış işareti; `/notifications`'da inceleme isteği ve yorum bildirimi; bildirime tıklayınca PR açılıyor ve bildirim okundu oluyor.
4. Reviewer merge ediyor (merge commit), zaman çizelgesinde merge olayı; "Branch'i sil" ile kaynak branch siliniyor, olay yazılıyor.

Sonuç: 23 adımın hepsi geçti, **0 CSP ihlali, 0 beklenmeyen konsol hatası**. `UI_SMOKE_SHOTS` ile PR listesi, PR sayfası (açık ve merge edilmiş) ve bildirim sayfasının açık/koyu ekran görüntüleri alındı ve gözle kontrol edildi.

Duman testi kullanıcıları ve geçici ADMIN'ler test sonunda askıya alındı; test API'si ve web süreçleri PID ile durduruldu.

## 5. Docker yığını (P6-10)

`pnpm stack:up` (`docker compose --profile full`, dev override ile `127.0.0.1:8080` ve `127.0.0.1:2222`), gerçek `git` ve `ssh` istemcisi, iki geçici USER (test sonunda askıya alındı, test reposu çöpe taşındı):

| Kontrol | Sonuç |
|---|---|
| Nginx üzerinden repo, collaborator, HTTPS clone ve feature branch push | ✅ |
| PR açıldı (`mergeable`), reviewer istendi, yorum yapıldı; reviewer'da 2 okunmamış bildirim | ✅ |
| Gerçek `sshd` üzerinden kaynak branch'e push: push eden "pull request #1 updated." görüyor, PR head'i ve commit sayısı güncel | ✅ |
| `refs/pull/1/head` HTTPS ile fetch edilebiliyor ve yeni head'de; `refs/pull/*`'a push reddediliyor | ✅ |
| Eski head ile merge `409 head_changed`; reviewer merge etti; `main` SSH'tan bakınca merge commit'i | ✅ |
| Yazar merge bildirimi aldı; kaynak branch merge edilen head'de silindi | ✅ |
| Zaman çizelgesi: `opened, review_requested, comment, pushed, merged, branch_deleted` | ✅ |
| PR listesi, PR sayfası, Değişen dosyalar ve `/notifications` nginx üzerinden nonce CSP ile sunuluyor | ✅ |
| `pnpm stack:down` | ✅ |

## 6. Bilinen sınırlar

1. **Faz 7'ye kalanlar:** satır yorumları, approve / request changes, zorunlu reviewer'lar ve branch koruma (`is_required` şimdilik hep `false`).
2. **E-posta bildirimi yok (Faz 9).** Bildirimler yalnızca uygulama içinde; zil dakikada bir, gezinmede ve sekme görünür olunca yenileniyor (push/websocket yok).
3. **Mergeability önbelleksiz.** Her açık PR detay isteğinde `merge-tree` okuma havuzunda çalışıyor (ADR-042 §6). Çok büyük repolarda detay sayfası yavaşlayabilir; Git zaman aşımı sınırlı.
4. **Merge, repo kilidini merge süresince tutuyor (ADR-021).** Aynı repoda o sırada başka bir PR yazması (yorum, reviewer, kapatma, push sonrası güncelleme) bekler. Transaction zaman aşımı 60 sn.
5. **Merge sonrası transaction düşerse ref CAS ile geri alınıyor.** Geri alma da başarısız olursa (bu arada başka bir push) hata loglanıyor; hedef branch merge commit'inde kalır ama PR açık görünür. Pencere çok dar, ama sıfır değil.
6. **Fast-forward ve rebase merge yok** (ADR-042 §7).
7. **Bildirim listesinde erişim kontrolü, kullanıcının bildirimi olan her repo için ayrı yapılıyor.** Beklenen ölçekte sorun değil; çok sayıda repodan bildirim alan bir kullanıcıda liste yavaşlar.
8. **Zaman çizelgesi en yeni 500 öğeyi gösteriyor**; daha eskiler için not çıkıyor, sayfalama yok.
9. **Yorumlarda harici görsel yok:** sayfa CSP'si (`img-src 'self'`) harici görselleri engelliyor. `@mention` yok.
10. **Bildirimdeki kullanıcı adı o anki değerdir;** repo yolu ve PR başlığı güncel değerden okunuyor.
11. **Tarayıcı duman testi ve Docker yığını doğrulaması CI'da çalışmaz** (Chrome ve çalışan yığın gerekir); elle çalıştırıldı.

## 7. CI

GitHub Actions `CI` iş akışı her commit'te çalışıyor: lint, typecheck, unit, e2e (PostgreSQL servisi, gerçek `git`), migration drift, build, Docker imajları ve imaj kontrolleri, gerçek `sshd` duman testi, gitleaks.

Faz 6 commit'lerinden `6c5bf56` (P6-06) CI'da typecheck'te kırıldı: e2e testinde olay satırlarının tipi daraltılmıştı (`role` alanı). Yerelde tsc commit'ten önce çalıştırılmamıştı. `29cb4c1`'de düzeltildi. Aynı çalıştırmada PostgreSQL'i durdurma adımı da `.env` olmadığı için ikinci bir hata veriyordu (veritabanı hiç başlatılmamıştı); adım artık `.env` yoksa atlanıyor.

P6-07, P6-08, P6-09 ve P6-10 commit'lerinin hepsinde CI başarılı. Son kod commit'i `5b4ca67` için çalıştırma 47666815262: **üç iş de başarılı** (lint/typecheck/test/build; Docker imajları ve imaj kontrolleri; gitleaks).
