# Faz 7 Test Raporu: Code Review ve Branch Protection

> **Tarih:** 2026-12-06 · **Kapsam:** P7-01 – P7-10 ([plan](PHASE_7_IMPLEMENTATION_PLAN.md), [ADR-043](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-043), [ADR-015](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-015)) · **Durum:** Ürün sahibi onayı bekliyor. Faz 8'e geçilmedi.

## 1. Özet

Faz 7 kapsamının tamamı uygulandı ve test edildi.

- **Branch koruma kuralları (ADR-043 §1–5):** Repo başına en çok 50 kural; desen branch adı veya `*` (`/` hariç) ve `**` (her şey). Bir branch'e uyan kurallar birleşir, her ayarın en sıkı değeri geçerli. Kural API'si ve ayarlar sayfası (MAINTAINER ve üstü), audit eski/yeni değerlerle. Branch listesinde "korumalı" etiketi.
- **Uygulama (ADR-015 kabul edildi):** Aynı karar fonksiyonları üç yerde: pre-receive (HTTPS ve SSH; force tespiti quarantine ortamında), branch API'si (oluşturma/silme) ve web merge'i. Doğrudan push (PR zorunluysa), force push, silme ve rolü yetmeyen push reddediliyor, mesajla ve `git.push.rejected` audit'iyle. Atlatma yok: repo sahibi ve ADMIN dahil.
- **Review'lar (ADR-043 §6–8):** Yorum, onay, değişiklik isteme; onay ve değişiklik isteme `review.approve` ister, yazar veremez; review görülen head'e (`expectedHeadOid`) bağlı. Her reviewer'ın etkili kararı son onayı, değişiklik isteği veya düşürmesi. Kural istiyorsa kaynak push'u eski onayları platform adına düşürür (değişiklik istekleri kalır). `repository.settings` gerekçeyle review düşürebilir. Zorunlu reviewer: işaretlemek DEVELOPER, kaldırmak MAINTAINER.
- **Satır yorumları (ADR-043 §10–11):** Yalnızca güncel diff'te görünen satıra; commit, taban, yol, taraf ve satırla saklanıyor, 4 satırlık diff parçasıyla. Konum her okumada `git diff -U0` ile hesaplanıyor: değişmeyen satır kayıyor, değişen satır "eski" (outdated). Konuşmalar: yanıt, çözümleme, düzenleme, yumuşak silme.
- **Merge koşulları (ADR-043 §9):** Merge kilidi içinde: merge rolü, gerekli onay sayısı (yalnızca hâlâ erişimi olan, yazar olmayan kullanıcılar; kural istiyorsa yalnızca güncel head'deki onaylar), engelleyen değişiklik isteği yok, zorunlu reviewer'lar onaylamış. Değilse `409 merge_blocked` + nedenler veya `403 merge_role_required`. PR detayında gereksinimler listeleniyor.
- **Web:** Ayarlarda kural yönetimi; Değişen dosyalar'da satır "+" düğmesi, tarayıcıda bekleyen yorumlar ve "İncelemeyi tamamla"; Sohbet'te review kartları ve konuşmalar; reviewer listesinde karar ve "zorunlu"; merge kutusunda gereksinimler.
- **Bildirimler:** `pull_request.approved`, `pull_request.changes_requested`, `pull_request.reviewed` (yazar ve reviewer'lara; eylemi yapana değil); konuşma yanıtları `pull_request.commented`.

Tek migration: `20261206153627_phase7_review_protection` (`pnpm db:drift`: "No difference detected"). Yeni npm bağımlılığı yok.

| Paket | Test | Sonuç |
|---|---|---|
| `scripts` (yasak API denetleyicisi) | 6 | ✅ 6/6 |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `packages/shared` (Faz 7: +49) | 145 | ✅ 145/145 |
| `apps/api` unit (Faz 7: +19) | 359 | ✅ 359/359 |
| `apps/api` e2e (gerçek PostgreSQL, gerçek `git`; Faz 7: +62) | 446 | ✅ 446/446 |
| `apps/web` (Faz 7: +13) | 217 | ✅ 217/217 |
| Tarayıcı duman testi (`apps/web/scripts/ui-smoke.mjs`, Chrome, production build) | 24 adım | ✅ (bkz. §4) |
| Docker yığını (`docker compose --profile full`, nginx ve gerçek `sshd`) | 34 adım | ✅ (bkz. §5) |

`pnpm lint` (yasak API kontrolü dahil), `pnpm typecheck`, `pnpm db:drift` ve `pnpm build` temiz.

```bash
pnpm db:up && pnpm db:migrate
pnpm lint && pnpm test && pnpm test:e2e && pnpm build
```

## 2. Tamamlanma kriterleri (G1–G10) ve testler

Yeni e2e dosyaları `apps/api/test/` altında: `schema-phase7` (26), `branch-protection` (14, gerçek HTTPS push), `pull-reviews` (21, gerçek HTTPS push), `git-ssh` içinde "branch protection over SSH" (1). Unit: `@tayyar/shared` `protection.spec` (desen, birleştirme, ret nedenleri), `review-position.spec` (7).

| # | Kriter | Kanıt | Sonuç |
|---|---|---|---|
| G1 | Koruma kuralları | `branch-protection`: oluştur/değiştir/sil yalnızca MAINTAINER ve üstü (DEVELOPER `403`, ADMIN override yok, gerekçeli istek de `403`), arşivli repo `403`; geçersiz desen `400`, aynı desen `409 pattern_exists`, 51. kural `422 too_many_rules`; audit eski ve yeni değerlerle; liste uyan branch sayısıyla. `protection.spec`: `*`/`**` eşleme, geçersiz desenler, birden çok kuralın en sıkı değerle birleşmesi. `schema-phase7`: desen uzunluğu, onay 0–10, rol CHECK'leri | ✅ |
| G2 | Git ile atlatma | `branch-protection` (gerçek HTTPS `git push`): varsayılan kuralla doğrudan push, force push ve silme OWNER için de reddediliyor, mesaj ref ve nedenle, `git.push.rejected` audit'i neden `branch_protection`; PR zorunlu değilken push rolü belirliyor, force push `allowForcePush` istiyor; korumasız branch'ler etkilenmiyor; kural silinince push geçiyor; tek ref reddedilirse push'un tamamı reddediliyor. `git-ssh` e2e: aynı kurallar `tayyar-serve` üzerinden. Docker yığını: gerçek `sshd` ile doğrudan push, geçmişi yeniden yazan force push, silme ve DEVELOPER push'u reddedildi | ✅ |
| G3 | Web ve API ile atlatma | `branch-protection`: branch API'siyle korumalı branch silme ve rolü yetmeyen oluşturma `403 branch_protected` + `reason` + `patterns`. `pull-reviews` › merge koşulları: onaysız merge OWNER için de `409 merge_blocked` (`approvals_required`); değişiklik isteği `changes_requested`; `merge_min_role` altında `403 merge_role_required` ve detayda `canMerge: false` | ✅ |
| G4 | Review'lar | `pull-reviews`: yazar onay veremez `403 cannot_review_own` (yorum yapabilir), REPORTER onay veremez ama yorum review'u yapabilir, yabancı `404`; eski head `409 head_changed`; boş yorum ve boş değişiklik isteği `400`; kapalı PR `409`; etkili karar son review (onay → değişiklik isteği → yorum: karar değişiklik isteği); `viewer.canReview/canApprove/canManageReviews` role göre; erişimi kalkan kullanıcının onayı sayılmıyor | ✅ |
| G5 | Eski onaylar | `pull-reviews`: kural açıkken kaynak push'u onayı düşürüyor (`review_dismissed`, aktör yok, neden `stale`), değişiklik isteği kalıyor; merge `approvals_required`, yeni head onaylanınca açılıyor; kural kapalıyken onay commit'inde kalıyor ve sayılıyor; onaydan sonra push, sonra kural açılırsa eski head'deki onay merge'te sayılmıyor. Gerekçeyle düşürme (`repository.settings`), geçersiz/üst üste düşürme `409 review_not_dismissable`, audit | ✅ |
| G6 | Zorunlu reviewer | `pull-reviews`: işaretlemek `pull_request.create`; zorunluyu çıkarmak veya işareti kaldırmak `repository.settings` istiyor (`403 required_reviewer_change`), audit `notRequired`; zorunlu reviewer onaylamadan merge `409` (`required_reviewers`), başkasının onayı yerine geçmiyor, kural yokken de geçerli | ✅ |
| G7 | Satır yorumları | `pull-reviews`: diff'te olmayan satır `422 line_not_in_diff` + `index`, olmayan dosya `422`; `diff_hunk` doğru 4 satır; gerçek push sonrası üstte iki satır eklenince konum 5 → 7 ve 9 → 11, yorumlanan satır değişince `outdated`; yanıt (kapalı PR'da da), çözümleme (başka REPORTER `403`; konuşma yazarı, PR yazarı, DEVELOPER), düzenleme yalnızca yazar, silme yazar veya `repository.settings` (yumuşak, audit), silinmiş köke yanıt `409`; PR başına 1 000 yorum (`422 too_many_comments`). `review-position.spec`: hunk eşleme, `-U0` aralıkları, eski/yeni taraf | ✅ |
| G8 | Bildirim ve zaman çizelgesi | `pull-reviews`: onay ve değişiklik isteği yazara ve diğer reviewer'lara, eylemi yapana yok; konuşma yanıtı kök yazarına `pull_request.commented`; audit kararı ve yorum sayısını yazıyor, metni yazmıyor. Zaman çizelgesinde review öğeleri başlattıkları konuşmalarla; yalnızca yanıt içeren review'lar ayrı öğe değil; düşürmeler olay olarak. Docker yığını: `opened, review:changes_requested, pushed, review:approved, merged` | ✅ |
| G9 | Web | `branch-protection.test.tsx` (5), `history.test.tsx` (+1), `pulls.test.tsx` (+7): kural listesi, oluşturma (varsayılanlar), düzenleme, silme, salt okunur görünüm; "korumalı" etiketi ve Türkçe ret mesajı; satır "+", bekleyen yorumlar, tek istekte review (görülen head), yazara onay kapalı, `line_not_in_diff` hangi yorum olduğunu söylüyor; review kartları, düşürme, yanıt, çözümleme; reviewer kararları ve zorunlu işaretleri (PUT işaretleri koruyor); merge kutusunda gereksinimler ve merge rolü. XSS: kural deseni, dosya yolu, satır yorumu, review özeti ve diff parçası yalnızca metin veya sanitize Markdown. Tarayıcı duman testi: 0 CSP ihlali | ✅ |
| G10 | Mevcut testler | Faz 1–6 testlerinin tamamı geçiyor; `BranchProtectionController` ve yeni PR rotaları route kapsama testinde; CI yeşil (bkz. §7) | ✅ |

## 3. Mutasyon kontrolleri

Kritik kontroller bilerek bozuldu, ilgili e2e dosyası çalıştırıldı, kod geri alındı (geçici betikle; betik commit'lenmedi, geri alındıktan sonra `src` birebir aynı):

| # | Bozulan kontrol | Yakalayan test |
|---|---|---|
| M1 | Yazar kendi PR'ını onaylayabiliyor | `pull-reviews` › kim onaylayabilir |
| M2 | Force push "ilerletme" sayılıyor | `branch-protection` › varsayılanlar; push rolü ve `allowForcePush` |
| M3 | Merge eski head'deki onayları sayıyor | `pull-reviews` › kural sonradan açılınca eski onay sayılmıyor |
| M4 | Merge zorunlu reviewer'lara bakmıyor | `pull-reviews` › zorunlu reviewer'lar onaylamalı |
| M5 | Erişimi kalkan kullanıcının onayı sayılıyor | `pull-reviews` › erişimi kalkan onaylayan |
| M6 | Push eski onayları düşürmüyor | `pull-reviews` › push onayları düşürür |
| M7 | Herkes zorunluluğu kaldırabiliyor | `pull-reviews` › zorunlu reviewer yetkileri |
| M8 | Diff dışı satıra yorum kabul ediliyor | `pull-reviews` › yalnızca diff'teki satırlar |
| M9 | Merge rolü kontrol edilmiyor | `pull-reviews` › `mergeMinRole` |

9/9 yakalandı. M3 ilk denemede yakalanmayacaktı (push zaten onayı düşürüyordu); eksik senaryo (onay → push → kural açılır → merge) bu yüzden test olarak eklendi.

## 4. Tarayıcı duman testi (P7-10)

`apps/web/scripts/ui-smoke.mjs`, Chrome (headless), production build (`next start`), gerçek nonce CSP. Faz 2–6 adımlarına ek olarak:

1. ADMIN (proje sahibi) repo ayarlarında `main` için kural ekliyor (varsayılanlar); branch listesinde `main` "korumalı", `feature/smoke` değil; gerçek `git push` ile `main`'e doğrudan push kuralın mesajıyla reddediliyor.
2. PR açılıyor; merge kutusunda "0/1 onay", merge formu yok. Yazar Değişen dosyalar'da satır "+" ile yorum yazıyor (XSS yükü ve Markdown), "İncelemeyi tamamla"da Onayla seçeneği kapalı, yorum review'u gönderiliyor; konuşma satırın altında, yük metin olarak, Markdown işlenmiş; Sohbet'te review kartı konuşmasıyla.
3. Reviewer (DEVELOPER) bildirimden PR'ı açıyor: merge formu yok; konuşmaya yanıt yazıyor; Değişen dosyalar'dan onaylıyor; Sohbet'te onay kartı, reviewer listesinde onay simgesi, merge kutusunda "1/1 onay" ve merge formu; merge ediyor, kaynak branch'i siliyor.

Sonuç: 24 adımın hepsi geçti, **0 CSP ihlali, 0 beklenmeyen konsol hatası**. `UI_SMOKE_SHOTS` ile kural ayarları, Değişen dosyalar (konuşmayla) ve onaylanmış PR sayfasının tam sayfa açık/koyu ekran görüntüleri alındı ve gözle kontrol edildi. Bu kontrolde PR yazarının kendi yorum review'u yüzünden reviewer listesinde çıktığı görüldü; düzeltildi (yazar listede yer almaz, e2e testi eklendi).

Duman testi kullanıcıları ve geçici ADMIN'ler test sonunda askıya alındı; test API'si (3021) ve web (3020) süreçleri PID ile durduruldu. Geliştirme sunucularına dokunulmadı.

## 5. Docker yığını (P7-10)

`pnpm stack:up` (`docker compose --profile full`, dev override ile `127.0.0.1:8080` ve `127.0.0.1:2222`), gerçek `git` ve `ssh` istemcisi, iki geçici USER (test sonunda askıya alındı, test reposu çöpe taşındı):

| Kontrol | Sonuç |
|---|---|
| DEVELOPER kural oluşturamıyor (`403`); OWNER `main` (varsayılanlar) ve `release/*` (PR zorunlu değil, force push ve silme yok) kurallarını ekliyor | ✅ |
| Gerçek `sshd`: `main`'e doğrudan push OWNER için de reddedildi ("changes must go through a pull request.") | ✅ |
| Gerçek `sshd`: `main`'e geçmişi yeniden yazan force push reddedildi ("force push is not allowed."); `main` yerinden oynamadı | ✅ |
| `release/1` OWNER tarafından SSH ile oluşturuldu; force push ve silme reddedildi; DEVELOPER'ın HTTPS push'u reddedildi ("pushing needs the Maintainer role."); branch API'siyle silme `403 branch_protected` | ✅ |
| Branch listesinde `main` ve `release/1` korumalı; korumasız `feature/x` SSH ile push edildi | ✅ |
| PR `blocked` (`requirements`); OWNER onaysız merge `409 merge_blocked`; yazar onay veremez `403` | ✅ |
| DEVELOPER satır yorumuyla değişiklik istedi; SSH push'tan sonra konuşma 2. satırdan 3. satıra kaydı | ✅ |
| Eski head'e onay `409 head_changed`; yeni head onaylandı; `mergeable`; OWNER squash merge etti | ✅ |
| Zaman çizelgesi: `opened, review:changes_requested, pushed, review:approved, merged` | ✅ |
| Ayarlar, branch'ler, PR sayfası ve Değişen dosyalar nginx üzerinden nonce CSP ile sunuluyor | ✅ |
| `pnpm stack:down` | ✅ |

## 6. Bilinen sınırlar

1. **Kural atlatma yok, acil durum anahtarı da yok.** Repo sahibi veya ADMIN bir istisna için kuralı değiştirmek veya silmek zorunda; değişiklik audit'e düşer (ADR-043 §5).
2. **Taslak review sunucuda tutulmuyor** (ADR-043 §12). Bekleyen satır yorumları tarayıcı belleğinde; sayfa yenilenirse kaybolur.
3. **Satır konumu her okumada hesaplanıyor.** Konuşma listesi istek başına en çok 50 farklı `git diff -U0` çalıştırır; çok sayıda farklı commit'e yazılmış yorum olan büyük PR'larda sayfa yavaşlayabilir. Önbellek yok.
4. **Satır yorumu yalnızca değişen dosyaların diff'inde görünen satırlara** yapılabilir (bağlam satırları dahil, dosyanın geri kalanı hariç). Çok satırlı seçim ve öneri (suggestion) yok.
5. **Yeniden adlandırılan veya silinen dosyadaki konuşmalar "eski" olur;** yeni yola taşınmaz.
6. **Eski onayların düşmesi hedefe uyan kurala bağlı.** Kural yoksa onay commit'inde kalır ve sayılır; kural sonradan açılırsa merge yalnızca güncel head'deki onayları sayar (push'ta düşürülmemiş olsa da).
7. **Force push mesajı:** PR zorunlu bir branch'e fast-forward olan push "changes must go through a pull request", geçmişi yeniden yazan push "force push is not allowed" mesajı alır; ikisi de reddedilir.
8. **Review düşürme gerekçesi `message` alanında** (izin guard'ı `reason` alanını yönetici override gerekçesi olarak okuduğu için; plan güncellendi).
9. **CODEOWNERS, durum kontrolleri (CI) ve imzalı commit zorunluluğu yok** (Faz 7 kapsamı dışında).
10. **Tarayıcı duman testi ve Docker yığını doğrulaması CI'da çalışmaz** (Chrome ve çalışan yığın gerekir); elle çalıştırıldı.
11. **Test altyapısında bir takılma bulundu ve sınırlandı.** Son doğrulamada API unit testleri, fixture repo'yu kuran `gitSync` yardımcısında (`spawnSync` + `input`, `git hash-object --stdin`) 25 dakika asılı kaldı: git süreci stdin'de EOF bekliyordu. Ürün kodu bu yolu kullanmıyor (`GitRunner` zaman aşımlı ve asenkron). Yardımcıya 30 sn zaman aşımı ve tek seferlik yeniden deneme eklendi; tekrar olursa test asılı kalmaz, açık bir hatayla düşer. Aynı çalıştırmada makine yüklüyken `ssh-keygen` RSA 3072 testi 5 sn sınırını bir kez aştı; yük yokken tekrar çalıştırmada bütün unit testler geçti.

## 7. CI

GitHub Actions `CI` iş akışı her commit'te çalışıyor: lint, typecheck, unit, e2e (PostgreSQL servisi, gerçek `git`), migration drift, build, Docker imajları ve imaj kontrolleri, gerçek `sshd` duman testi, gitleaks.

Faz 7 commit'lerinden `9f6ecb5` (P7-03/04) CI'da typecheck'te kırıldı: e2e testindeki bir yardımcı `string | null` döndürüyordu. Yerelde yalnızca `src` tsconfig'i çalıştırılmıştı; testleri de kapsayan kök `pnpm typecheck` her commit'ten önce çalıştırılmaya başlandı. `f07089c`'de düzeltildi. `f1be393` ve `c2d0a8b` çalıştırmaları, hemen ardından gelen push'lar nedeniyle CI'ın eşzamanlılık kuralıyla iptal edildi; içerikleri sonraki çalıştırmalarda test edildi. `85b2536` (P7-08) ve `acce282` (P7-09) çalıştırmaları başarılı. Son kod commit'i `ade8acb` (P7-10) için çalıştırma 47674634925: **üç iş de başarılı** (lint/typecheck/test/build; Docker imajları ve imaj kontrolleri; gitleaks).
