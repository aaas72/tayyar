# Faz 7: Code Review ve Branch Protection Uygulama Planı

> **Durum:** Uygulandı, ürün sahibi onayı bekliyor ([PHASE_7_TEST_REPORT](PHASE_7_TEST_REPORT.md)) · **Tarih:** 2026-12-06 · **Onay:** ürün sahibi (Faz 6 onayı: "onaylıyorum faz 7'ye geçebilirsin")
> İlgili: [ADR-043](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-043) · [ADR-015](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-015) · [ADR-042](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-042) · [DATABASE_DESIGN §2.2–2.3](../architecture/DATABASE_DESIGN.md) · [GIT_ENGINE_DESIGN §9](../architecture/GIT_ENGINE_DESIGN.md#9-hook-mekanizması) · [SECURITY_ARCHITECTURE §4.2](../architecture/SECURITY_ARCHITECTURE.md#42-izin-matrisi-başlangıç)

Faz 7, Faz 6'nın pull request akışına inceleme ve koruma ekler: branch koruma kuralları (Git push'unda, branch API'sinde ve web merge'ünde aynı kararla), review'lar (onay, değişiklik isteme, yorum), eski onayların düşmesi, zorunlu reviewer'lar, satır yorumları ve onaysız merge engeli.

## 1. Kararlar

| # | Karar | Kaynak |
|---|---|---|
| 1 | Repo başına en çok 50 koruma kuralı; `*` ve `**` jokerli desen; eşleşen kurallar birleşir, en sıkı değer geçerli | ADR-043 §1–3 |
| 2 | Silme, force push, ilerletme ve oluşturma kuralları pre-receive (HTTPS, SSH) ve branch API'sinde aynı servisle | ADR-043 §4, ADR-015 |
| 3 | Atlatma yok (OWNER ve ADMIN dahil); gevşetmek için kural değişir ve audit'e düşer | ADR-043 §5 |
| 4 | Onay ve değişiklik isteme `review.approve`, yazar onaylayamaz; etkili karar son review; erişimi kalkanın review'u sayılmaz | ADR-043 §6 |
| 5 | Eski onaylar push'ta düşer; merge'te yalnızca güncel head'deki onaylar sayılır | ADR-043 §7 |
| 6 | Zorunlu reviewer: eklemek `pull_request.create`, kaldırmak `repository.settings` | ADR-043 §8 |
| 7 | Merge koşulları kilit içinde: rol, onay sayısı, değişiklik isteği, zorunlu reviewer'lar | ADR-043 §9 |
| 8 | Satır yorumları güncel diff'teki satıra; konum okurken `git diff -U0` ile; değişen satır "outdated" | ADR-043 §10–11 |
| 9 | Taslak review yok; tarayıcı taslakları toplar | ADR-043 §12 |

## 2. Akışlar

**Push (pre-receive):** Hook ref güncellemelerini gönderir → API her ref için force bayrağını quarantine ortamında hesaplar → `BranchProtectionService.evaluate(rules, ref, işlem, rol)` → ret varsa her ref için mesaj, `git.push.rejected` audit (neden `branch_protection`).

**Review:** Files sekmesinde satıra "+" → taslak yorum (tarayıcıda) → "İncelemeyi tamamla": metin, Yorum / Onayla / Değişiklik iste → `POST …/reviews {state, body, expectedHeadOid, comments[]}` → satır kilidi altında review ve yorumlar, audit, bildirim.

**Kaynak push'u:** `RefUpdates` PR'ı günceller → hedefe uyan kurallar `dismiss_stale_approvals` istiyorsa eski onaylar `DISMISSED`, `review_dismissed` olayı.

**Merge:** Faz 6 akışı + kilit içinde kural ve review kontrolü (`409 merge_blocked` + nedenler, `403 merge_role_required`).

## 3. API yüzeyi

| Uç | Yetki | Açıklama |
|---|---|---|
| `GET /api/v1/repos/:ns/:repo/branch-protections` | `repository.read` | Kurallar ve her kurala uyan mevcut branch sayısı |
| `POST …/branch-protections`; `PATCH`, `DELETE …/branch-protections/:id` | `branch_protection.manage` | Kural oluştur/değiştir/sil. Hatalar: `409 pattern_exists`, `422 too_many_rules`, `400` geçersiz desen; arşivli `403` |
| `GET …/branches` | `repository.read` | Her branch'e `protected` eklenir |
| `POST …/pulls/:number/reviews` | durum `comment`: `comment.create`; `approve` / `request_changes`: `review.approve`, yazar değil | `{state, body, expectedHeadOid, comments: [{path, side, line, body}]}` (≤ 50). Hatalar: `409 head_changed`, `pull_request_not_open`; `422 line_not_in_diff`, `review_empty`; `403 cannot_review_own` |
| `POST …/pulls/:number/reviews/:id/dismiss` | `repository.settings` | `{message}` (gerekçe; `reason` alanı yönetici override'ına ayrılmış); yalnızca etkili onay veya değişiklik isteği |
| `GET …/pulls/:number/threads` | `repository.read` | Satır yorumu konuşmaları, güncel konumları ve `outdated` bayrağıyla |
| `POST …/pulls/:number/threads/:id/replies` | `comment.create` | `{body}` |
| `PUT …/pulls/:number/threads/:id/resolution` | PR yazarı, kök yorumun yazarı veya `pull_request.create` | `{resolved}` |
| `PATCH`, `DELETE …/pulls/:number/review-comments/:id` | düzenleme yazar; silme yazar veya `repository.settings` | Satır yorumu düzenleme, yumuşak silme |
| `PUT …/pulls/:number/reviewers` | `pull_request.create`; zorunluluğu kaldırmak `repository.settings` | `{usernames, required}` (`required` ⊆ `usernames`) |
| `GET …/pulls/:number`, `…/timeline` | `repository.read` | Detayda review durumları ve merge gereksinimleri; zaman çizelgesinde review öğeleri ve konuşmaları |

## 4. İş kalemleri

| ID | İş | Test |
|---|---|---|
| P7-01 | ADR-043, plan, DATABASE_DESIGN, GIT_ENGINE ve yol haritası güncellemesi | – |
| P7-02 | Migration: `protected_branches`, `reviews`, `review_comments`; olay ve bildirim türleri | `db:drift`, CHECK ve unique testleri |
| P7-03 | `BranchProtectionService`: desen eşleme, birleştirme, kural API'si, audit; branch listesinde `protected` | Unit: desen ve birleştirme; e2e: izinler, sınırlar, audit |
| P7-04 | Uygulama: pre-receive (HTTPS, SSH) ve branch API'si | e2e: gerçek `git push` ile doğrudan push, force push, silme, oluşturma, rol; korumasız branch etkilenmez |
| P7-05 | Review'lar: gönderme, etkili karar, düşürme, eski onaylar, zorunlu reviewer'lar, bildirimler, zaman çizelgesi | e2e: yazar onaylayamaz, `head_changed`, push sonrası düşme, erişimi kalkan reviewer, bildirim alıcıları |
| P7-06 | Satır yorumları: doğrulama, konuşmalar, yanıt, çözümleme, düzenleme/silme, konum ve outdated | Unit: konum eşleme; e2e: diff dışı satır `422`, push sonrası kayma ve outdated |
| P7-07 | Merge koşulları ve mergeability gereksinimleri | e2e: onaysız merge `409`, değişiklik isteği, zorunlu reviewer, `merge_min_role`, eski onay |
| P7-08 | Web: branch koruma ayarları, branch listesinde işaret | Bileşen testleri |
| P7-09 | Web: Değişen dosyalar'da satır yorumları ve review gönderme; Sohbet'te review'lar ve konuşmalar; reviewer durumları; merge kutusunda gereksinimler | Bileşen testleri; XSS (review, satır yorumu, yol) |
| P7-10 | Tarayıcı duman testi, Docker yığını, test raporu, dokümanlar | Duman testi: kural → reddedilen push → review → onay → merge; yığında SSH ile reddedilen force push |

## 5. Tamamlanma kriterleri

| # | Kriter | Beklenen |
|---|---|---|
| G1 | Koruma kuralları | Oluştur/değiştir/sil yalnızca MAINTAINER ve üstü; desen doğrulama; birleştirme en sıkı değeri veriyor; audit eski/yeni değerlerle |
| G2 | Git ile atlatma | HTTPS ve SSH'ta korumalı branch'e doğrudan push, force push, silme ve rolü yetmeyen push reddediliyor, mesaj ve audit var; korumasız branch'ler etkilenmiyor |
| G3 | Web ve API ile atlatma | Branch API'siyle korumalı branch silme/oluşturma kurala uyuyor; onaysız, değişiklik istenmiş veya rolü yetmeyen merge reddediliyor; OWNER da atlatamıyor |
| G4 | Review'lar | Onay ve değişiklik isteme yalnızca `review.approve` sahibine, yazara değil; eski head `409`; etkili karar son review; erişimi kalkan kullanıcının review'u sayılmıyor |
| G5 | Eski onaylar | Kural açıkken kaynak push'u onayları düşürüyor ve merge'i engelliyor; kural kapalıyken onay kalıyor |
| G6 | Zorunlu reviewer | Zorunlu reviewer onaylamadan merge yok; zorunluluğu kaldırmak `repository.settings` istiyor |
| G7 | Satır yorumları | Yalnızca diff'teki satıra; yanıt, çözümleme, düzenleme/silme yetkileri; push sonrası değişmeyen satırda kayma, değişende outdated |
| G8 | Bildirim ve zaman çizelgesi | Onay, değişiklik isteme ve yorum review'u doğru alıcılara; eylemi yapana yok; review'lar ve düşürmeler zaman çizelgesinde |
| G9 | Web | Koruma ayarları, satır yorumu ve review akışı, merge kutusunda gereksinimler; kullanıcı içeriği yalnızca metin veya sanitize Markdown; 0 CSP ihlali |
| G10 | Mevcut testler | Faz 1–6 testleri geçer; yeni rotalar route kapsama testinde; CI yeşil |
