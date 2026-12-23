# Faz 14: Repo Şablonları Uygulama Planı

> **Durum:** Uygulandı, ürün sahibi onayladı (2026-12-13) ([test raporu](PHASE_14_TEST_REPORT.md)) · **Tarih:** 2026-12-12 · **Onay:** ürün sahibi (Faz 13 onayı ve "devam et en güzel haliyle"; sıra 2026-12-08'de konuşulmuştu)
> İlgili: [ADR-065](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-065) · [ADR-039](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-039) §1 · [ADR-062](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-062) §5 · [GIT_ENGINE_DESIGN](../architecture/GIT_ENGINE_DESIGN.md) §4.2 · [SECURITY_ARCHITECTURE](../architecture/SECURITY_ARCHITECTURE.md) §4.1

Faz 14 ile bir repo şablon olarak işaretlenir ve yeni repolar onun dosyalarıyla, temiz bir geçmişle başlar. Şirketin ortak başlangıç projesi (ör. CI'ı ve `.gitignore`'u hazır bir site iskeleti) "kurumsal şablon" olarak herkese açılabilir. Şablonsuz yeni repolar için Node.js ve Python `.gitignore` dosyaları sunulur.

## 1. Kararlar

| # | Karar | Kaynak |
|---|---|---|
| 1 | Üç durum: şablon değil / erişimi olanlar / kurumsal; kurumsala yalnızca ADMIN geçirir; audit | ADR-065 §1 |
| 2 | Yalnızca varsayılan dalın son ağacı, tek commit; geçmiş ve diğer her şey kopyalanmaz | §2 |
| 3 | Kullanılabilir şablon: üyesi olunan + kurumsal; erişilemeyen = bulunamayan | §3 |
| 4 | `rev-list --objects` + `pack-objects` ile yalnızca ağaç nesneleri; 200 MB sınırı; allowlist'e `pack-objects` | §4 |
| 5 | Node.js ve Python `.gitignore` (`.env` dışarıda) | §5 |
| 6 | `GET /v1/repo-templates`; `templateScope` repo yanıtında | §6 |

## 2. Veri modeli (migration `phase14_repo_templates`)

| Tablo | Değişiklik |
|---|---|
| `repositories` | + `template_scope "TemplateScope"` (`MEMBERS` \| `EVERYONE`, `NULL` = şablon değil) |

## 3. API

| Uç | Değişiklik | İzin |
|---|---|---|
| `POST /v1/repos/:ns` | `template` (tam ad) veya `gitignore` (`node` \| `python`) | `repository.create` + şablona erişim |
| `PATCH /v1/repos/:ns/:repo` | `templateScope` (`MEMBERS` \| `EVERYONE` \| `null`); `EVERYONE`'a geçiş yalnızca ADMIN | `repository.settings` |
| `PUT /v1/admin/repos/:ns/:repo/template` | `{ scope, reason }`: üye olmayan ADMIN için yalnızca şablon kapsamı, gerekçeli override | sistem ADMIN |
| `GET /v1/repo-templates` | kullanılabilir şablonlar | oturum veya `api:read` PAT |
| `GET /v1/repos…` | yanıtlarda `templateScope` | `repository.read` |

## 4. İş kalemleri

| ID | İş | Test |
|---|---|---|
| P14-01 | ADR-065, plan, GIT_ENGINE §4.2 allowlist | – |
| P14-02 | Kolon, enum, migration, paylaşılan şemalar | şema birim testleri |
| P14-03 | `GitWriter.copyTree`: ağaç nesnelerini paketleyip yeni repoya yazma, boyut sınırı | birim (gerçek git ile): geçmişteki dosya taşınmaz, sınır |
| P14-04 | Oluşturma akışı: şablon çözümleme, erişim, boş şablon, `.gitignore`, audit | e2e |
| P14-05 | Şablon işareti: PATCH, ADMIN kuralı, audit; şablon listesi | e2e |
| P14-06 | Arayüz: yeni repo formu, ayar kartı, rozet ve "Bu şablonu kullan" | bileşen testleri |
| P14-07 | Duman testi, belgeler, test raporu | duman testi, 0 CSP ihlali |

## 5. Çıkış kriterleri

| # | Kriter |
|---|---|
| N1 | Şablondan oluşturulan repo şablonun varsayılan dalındaki dosyaları içerir; tek commit, yazar oluşturan kişi |
| N2 | Şablonun geçmişindeki (son hâlde olmayan) dosyalar yeni repoda hiçbir nesne olarak bulunmaz |
| N3 | Erişimi olmayan kişi `MEMBERS` şablonu kullanamaz ve listede görmez; `404` bulunamayanla aynı |
| N4 | `EVERYONE` şablonu herkes kullanır ama repoyu gezemez; yalnızca ADMIN `EVERYONE` yapar |
| N5 | Boş, silinmiş veya sınırı aşan şablon anlaşılır hatayla reddedilir, diskte artık kalmaz |
| N6 | `.gitignore` seçimi ilk commit'e girer; şablonla birlikte seçilemez |
| N7 | İşaret değişikliği ve şablondan oluşturma audit'te |
| N8 | Duman testinde şablondan oluşturma, 0 CSP ihlali |
