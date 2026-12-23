# Faz 8: Release Uygulama Planı

> **Durum:** Uygulanıyor · **Tarih:** 2026-12-06 · **Onay:** ürün sahibi (Faz 7 onayı: "onaylıyorum faz 8'e geçebilirsin")
> İlgili: [ADR-044](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-044) · [ADR-033](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-033) · [ADR-040](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-040) · [DATABASE_DESIGN §2.3](../architecture/DATABASE_DESIGN.md) · [GIT_ENGINE_DESIGN §6–7](../architecture/GIT_ENGINE_DESIGN.md) · [SECURITY_ARCHITECTURE §4.2](../architecture/SECURITY_ARCHITECTURE.md#42-izin-matrisi-başlangıç)

Faz 8 sürüm yayınlamayı ekler: tag listesi ve web'den annotated tag, SemVer doğrulamalı release'ler (taslak ve yayın), önceki tag'den bu yana commit ve PR'lardan release notu taslağı, branch, tag veya commit için zip ve tar.gz arşiv indirme.

## 1. Kararlar

| # | Karar | Kaynak |
|---|---|---|
| 1 | Tag yazmaları `tag.create`, release'ler `release.manage` (ikisi de MAINTAINER ve üstü); branch kuralları tag'lere uygulanmaz | ADR-044 §1 |
| 2 | Yayınlanmış release'in tag'i push'ta ve API'de taşınamaz, silinemez (atlatma yok) | ADR-044 §2 |
| 3 | Platformun yazdığı tag'ler annotated; tagger işlemi yapan kullanıcı | ADR-044 §3 |
| 4 | Release tag'i `v` + SemVer 2.0.0; ön sürüm bölümü varsa release ön sürümdür | ADR-044 §4 |
| 5 | Taslak → yayın; tag yoksa yayında oluşturulur; yayınlanan geri alınmaz; silme tag'i bırakır | ADR-044 §5 |
| 6 | "Son sürüm": yayınlanmış, ön sürüm olmayan en yüksek SemVer | ADR-044 §6 |
| 7 | Release notu taslağı: önceki SemVer tag'den bu yana merge edilen PR'lar ve commit'ler; kaydedilmez | ADR-044 §7 |
| 8 | Arşiv: dosyaya üretilir, 1 saat önbellek, süre/boyut/eşzamanlılık limitleri | ADR-044 §8 |

## 2. Akışlar

**Release yayını:** Form (tag, hedef, başlık, notlar, ön sürüm) → `POST …/releases {draft: false}` → repo satır kilidi altında: tag yoksa `git tag -a` (yazma dondurma ve disk kontrolüyle) → `releases` kaydı → audit `release.created` + `release.published`.

**Taslağı yayınlama:** `POST …/releases/:tag/publish` → kilit altında tag'in varlığı kontrol edilir; yoksa `target_sha` üzerinde oluşturulur, varsa release ona bağlanır → `published_at`.

**Tag push'u:** pre-receive Faz 5 kuralları (`tag.create`) + taşınan veya silinen tag yayınlanmış bir release'e aitse ret (`git.push.rejected`, neden `release_tag`).

**Arşiv:** `GET …/download?ref&format` → ref çözülür → önbellekte varsa gönderilir; yoksa (repo başına tek üretim) `git archive` geçici dosyaya → atomik ad değiştirme → `Content-Length` ile akış.

## 3. API yüzeyi

| Uç | Yetki | Açıklama |
|---|---|---|
| `GET /api/v1/repos/:ns/:repo/tags` | `repository.read` | Tag'ler: ad, tür (annotated/lightweight), commit, tagger, tarih, mesaj konusu, bağlı release; yeniden eskiye, en çok 1 000 |
| `POST …/tags` | `tag.create` | `{name, target, message}` → annotated tag. Hatalar: `409 tag_exists`, `404 ref_not_found`, `400 invalid_tag`; arşivli `403`; dondurma `503` |
| `DELETE …/tags/*name` | `tag.create` | Hatalar: `404 tag_not_found`, `409 tag_in_release` |
| `GET …/releases` | `repository.read` | Sayfalı (20); taslaklar yalnızca `release.manage` sahibine; `latest` işareti |
| `GET …/releases/:tag` | `repository.read` (taslak: `release.manage`) | Release ayrıntısı |
| `POST …/releases` | `release.manage` | `{tagName, target?, title, notes, prerelease, draft}`. Hatalar: `400 invalid_version`, `409 release_exists`, `422 target_required`, `422 target_mismatch` |
| `PATCH …/releases/:tag` | `release.manage` | Taslakta tüm alanlar; yayınlanmışta başlık, notlar, ön sürüm |
| `POST …/releases/:tag/publish` | `release.manage` | Taslağı yayınlar (`409 already_published`) |
| `DELETE …/releases/:tag` | `release.manage` | Kaydı siler, tag kalır |
| `POST …/releases/generate-notes` | `release.manage` | `{tagName, target?, previousTag?}` → `{previousTag, markdown, commitCount, pullRequestCount, truncated}` |
| `GET …/download?ref=&format=zip\|tar.gz` | `repository.read` (`api:read` PAT) | Dosya; `413 archive_too_large`, `503` meşgul/disk |

## 4. İş kalemleri

| ID | İş | Test |
|---|---|---|
| P8-01 | ADR-044, plan, DATABASE_DESIGN, GIT_ENGINE, SECURITY ve yol haritası güncellemesi | – |
| P8-02 | Migration: `releases`; ortak şemalar ve SemVer (ayrıştırma, öncelik) | Unit: SemVer doğrulama ve sıralama; `db:drift`; CHECK testleri |
| P8-03 | Tag'ler: okuma, annotated tag yazma, tag API'si, audit; pre-receive'de release tag'i koruması | Unit: tag listesi ayrıştırma; e2e: izinler, branch kuralının tag'e etkisizliği, gerçek `git push` ile release tag'i taşıma/silme reddi |
| P8-04 | Release'ler: oluşturma, taslak, yayın, düzenleme, silme, görünürlük, "son sürüm" | e2e: izinler, taslak gizliliği, SemVer, tag oluşturma, push'la oluşan tag'e bağlanma, arşivli repo |
| P8-05 | Release notu taslağı | e2e: önceki tag seçimi, PR ve commit listesi, limitler, Markdown kaçışı |
| P8-06 | Arşiv indirme: `GitRunner` dosya çıktısı, önbellek, limitler, temizlik işi | Unit: runner limitleri; e2e: zip/tar.gz içeriği, `export-ignore`, boyut limiti `413`, yetkisiz `404`, PAT |
| P8-07 | Web: tag listesi ve tag oluşturma/silme; kod sayfasında arşiv indirme menüsü | Bileşen testleri |
| P8-08 | Web: release listesi, ayrıntı, oluşturma/düzenleme formu, not taslağı, repo sekmesi | Bileşen testleri; XSS (notlar, başlık, tag mesajı) |
| P8-09 | Tarayıcı duman testi, Docker yığını, test raporu, dokümanlar | Duman testi: tag → release taslağı → notlar → yayın → arşiv indirme; yığında SSH ile release tag'i silme reddi |

## 5. Tamamlanma kriterleri

| # | Kriter | Beklenen |
|---|---|---|
| H1 | Tag yetkisi | Tag oluşturma/taşıma/silme push'ta ve API'de yalnızca MAINTAINER ve üstü; `push_min_role: DEVELOPER` ve `**` deseni bunu değiştirmiyor; MAINTAINER korumalı desene uyan tag'i yazabiliyor |
| H2 | Release tag'i | Yayınlanmış release'in tag'i HTTPS, SSH ve API'de taşınamıyor ve silinemiyor (OWNER dahil); release silinince mümkün |
| H3 | Annotated tag | Web/API tag'i annotated, tagger kullanıcı, mesaj doğru; var olan tag'in üzerine yazılmıyor |
| H4 | SemVer | Geçersiz sürüm `400`; ön sürüm bayrağı zorunlu; "son sürüm" SemVer önceliğine göre |
| H5 | Release yaşam döngüsü | Taslak gizli; yayında tag oluşuyor veya mevcut tag'e bağlanıyor; düzenleme kuralları; silme tag'i bırakıyor; audit kayıtları |
| H6 | Release notları | Önceki tag doğru seçiliyor; aralıktaki PR'lar ve commit'ler listeleniyor; limitler ve kaçış |
| H7 | Arşiv | zip ve tar.gz doğru içerikle; limitler (`413`, `503`); önbellek ve temizlik; yetkisiz kullanıcı `404` |
| H8 | Web | Tag ve release ekranları, indirme menüsü; kullanıcı içeriği yalnızca metin veya sanitize Markdown; 0 CSP ihlali |
| H9 | Mevcut testler | Faz 1–7 testleri geçer; yeni rotalar route kapsama testinde; CI yeşil |
