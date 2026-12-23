# Faz 17: Kod İçinde Arama Uygulama Planı

> **Durum:** Onaylandı (2026-12-13: "Kod aramasına başla"); uygulandı, test raporu: [PHASE_17_TEST_REPORT](PHASE_17_TEST_REPORT.md); ürün sahibi onayladı (2026-12-13) · **Tarih:** 2026-12-13 · **Onay:** Faz 16 onayı ve "#3'e geç"; mimari, arama kutusu, sonuç sayfası ve yönetici kapsamı 2026-12-13
> İlgili: [ADR-068](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-068) · GitHub issue #3 · [ADR-065](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-065) §3 · [GIT_ENGINE_DESIGN](../architecture/GIT_ENGINE_DESIGN.md) §6 · [DATABASE_DESIGN](../architecture/DATABASE_DESIGN.md) §2.8

Faz 17 ile kullanıcı bir kelimeyi, fonksiyon adını veya metni arayıp hangi repoda, hangi dosyada, hangi satırda geçtiğini görür. Arama, yalnızca kullanıcının erişebildiği repoların varsayılan dalında yapılır. Repo içinde dosya adına göre "dosyaya git" de eklenir.

## 1. Kararlar

| # | Karar | Kaynak |
|---|---|---|
| 1 | Varsayılan dal aranır; kapsamlar "bu repoda" ve "tüm repolarım"; regex ve sembol arama yok | ADR-068 §1 |
| 2 | Dizin PostgreSQL'de, `pg_trgm` GIN indeksi; ayrı servis yok | §2, ürün sahibi kararı |
| 3 | Push/web commit/merge sonrası kuyruk, API zamanlayıcısı, artımlı (ağaç OID karşılaştırması, yalnızca değişen dosyalar okunur), 1 dk hedef; 10 dk'da bir tutarlılık işi | §3 |
| 4 | İkili, >512 KB, minify, `node_modules`, kilit dosyaları, `.env`/anahtar dosyaları dizine girmez | §3 |
| 5 | Genel arama yalnızca üyelikler (ADMIN/AUDITOR dahil); bu repoda `repository.read` | §4, ürün sahibi kararı |
| 6 | Düz metin, niteleyiciler `repo:` `path:` `ext:` `lang:` `case:yes`; parametreli SQL, 5 sn sınır | §5–6 |
| 7 | Üst çubukta arama kutusu (`/`), repo içinde "Bu repoda" ön seçili; sonuç sayfasında solda filtreler | §9, ürün sahibi kararı |
| 8 | Aramalar audit'e ve günlüğe yazılmaz; dizin yeniden kurma audit'e yazılır | §10 |
| 9 | Dizin tabloları yedeğe alınmaz, geri yüklemeden sonra yeniden kurulur | §11 |

## 2. Veri modeli

Migration `phase17_code_search`:

- `CREATE EXTENSION IF NOT EXISTS pg_trgm` (`tayyar_migrator`, trusted uzantı; yerelde geri alınan işlemle denendi).
- `code_search_repos`: `repository_id` (PK, FK cascade), `commit_sha` (dizinlenen, null = hiç), `state` (`QUEUED` / `RUNNING` / `READY` / `FAILED`), `queued_at`, `leased_until`, `indexed_at`, `files`, `bytes`, `partial` (sınıra takıldı), `error` (≤ 500).
- `code_search_files`: (`repository_id`, `path`) PK, `blob_oid`, `ext`, `language`, `size`, `content`. İndeksler: `content gin_trgm_ops`, `path gin_trgm_ops` (GIN), `(repository_id, language)`.
- `tayyar_app` yetkileri varsayılan ayrıcalıklarla gelir. `pnpm db:drift` boş kalmalı.

## 3. API

| Uç | İş | İzin |
|---|---|---|
| `GET /v1/search/code?q=&page=` | tüm repolarım (üyelikler); `repo:` niteleyicisiyle tek repo | oturum veya `api:read` token |
| `GET /v1/repos/:ns/:repo/search/code?q=&page=` | bu repoda | `repository.read` (`404`) |
| `GET /v1/repos/:ns/:repo/paths?ref=` | dosyaya git: seçili ref'in yolları | `repository.read` |
| `GET /v1/admin/code-search` | dizin durumu (sayılar, boyut, hatalı repolar) | ADMIN/AUDITOR |
| `POST /v1/admin/code-search/rebuild` | tek repo veya tümünü yeniden kuyruğa al; audit `code_search.rebuild_requested` | ADMIN |

Yanıt: `{ total, capped, page, files: [{ repository, path, language, blobUrl, groups: [{ lines: [{ number, text, ranges }] }] }], facets: { repositories, languages }, stale: [repo], partial: [repo] }`. Hata kodları: `query_invalid` (400, neden), `term_too_short` (400), `search_timeout` (503), `search_disabled` (404).

## 4. İş kalemleri

| ID | İş | Test |
|---|---|---|
| P17-01 | ADR-068, plan; DATABASE §2.8, SECURITY (arama yetkisi, günlük kuralı), GIT_ENGINE §6, SYSTEM_ARCHITECTURE akışı, yol haritası, issue #3 | – |
| P17-02 | Paylaşılan: sorgu ayrıştırıcı (kelime, tırnak, niteleyiciler, sınırlar), uzantı → dil eşlemesi, dizin dışı kuralları, yanıt şemaları | birim (ayrıştırıcı ve özel karakter örnekleri) |
| P17-03 | Migration, `pg_trgm`, tablolar ve GIN indeksleri | `db:drift`, rol testi |
| P17-04 | Dizinleyici: kuyruk, kira, ağaç OID karşılaştırması, `cat-file --batch`, dizin dışı kuralları, sınırlar ve kısmi dizin, tutarlılık işi, tetikleyiciler (`RefUpdatesService.applied`, varsayılan dal değişimi, repo oluşturma, silme) | birim (gerçek `git`: ekle/değiştir/sil/taşı, zorla push, ikili, büyük, minify, `.env`); e2e (push'tan sonra aranabilir) |
| P17-05 | Arama servisi: yetki filtresi (üyelik / tek repo), parametreli SQL, `LIKE` kaçışı, zaman sınırı, sıralama, sayfalama, sayım sınırı, yan filtreler, satır grupları ve vurgu aralıkları | e2e: yetki matrisi, özel karakterler, büyük/küçük harf, niteleyiciler, sayfalama |
| P17-06 | Dosyaya git ucu, yönetici durum ve yeniden kurma uçları, ayarlar (`CODE_SEARCH_*`), yedekte `--exclude-table-data`, DISASTER_RECOVERY, README | e2e; yedek birim testi |
| P17-07 | Arayüz: üst çubukta arama kutusu (`/`, kapsam, açılır liste, dar ekranda simge), `/search` sonuç sayfası (filtreler, kartlar, vurgu, sayfalama, Aa, güncel olmayan/kısmi notu), satır bağlantısında satırın vurgulanması | bileşen testleri |
| P17-08 | Arayüz: repo sayfasında "Dosyaya git" düğmesi ve `t` kısayolu; yönetici sistem sayfasında dizin kartı | bileşen testleri |
| P17-09 | Performans: sentetik veri üreticisi (100 repo, 1 GB üretilmiş kod) ve ölçüm betiği; staging'de p95 süresi | ölçüm raporda |
| P17-10 | Duman testi (repo içi ve genel arama, yetkisiz repo sonuçta yok, push'tan sonra arama, dosyaya git), test raporu, `PROJECT_STATUS` | duman testi, 0 CSP ihlali |

## 5. Çıkış kriterleri

| # | Kriter |
|---|---|
| S1 | Repo içinde ve tüm repolarda arama dosya, satır ve vurgulu eşleşmeyi gösterir; satır numarası dosyada o satıra gider |
| S2 | Kullanıcı yalnızca üyesi olduğu (genel) veya okuyabildiği (bu repoda) repoların sonucunu görür; ADMIN/AUDITOR genel aramada yalnızca üyeliklerini görür; göremediği repoda `404`; üyelikten çıkarılınca sonuçlar hemen kaybolur |
| S3 | Silinen repo ve silinen projenin repoları hiçbir sonuçta yok; arşivli repo aranır |
| S4 | Push, web commit ve merge sonrası içerik 1 dk içinde aranabilir; silinen dosya sonuçtan çıkar; zorla push doğru dizinlenir |
| S5 | İkili, büyük, minify, `node_modules`, kilit ve `.env`/anahtar dosyaları dizine girmez; repo sınırı aşılınca kısmi dizin belirtilir |
| S6 | Tırnak, `-`, `*`, `%`, `_`, `\`, `;` ve SQL/komut benzeri terimler metin olarak aranır; ham SQL yok (lint), zaman sınırı aşımı `503` |
| S7 | Niteleyiciler (`repo:`, `path:`, `ext:`, `lang:`, `case:yes`), sayfalama, 1000 sınırı ve yan filtre sayıları doğru |
| S8 | Dosyaya git her dalda çalışır; `t` kısayolu açar |
| S9 | 100 repo / 1 GB sentetik kodda genel arama p95 < 2 sn (staging ölçümü) |
| S10 | Duman testinde arama akışları; 0 CSP ihlali; aramalar audit'te ve günlükte yok, yeniden kurma audit'te var |

## 6. Riskler

- **Disk:** dizin, kod boyutunun 2–3 katı yer tutar. Sistem sayfası ve disk kartı gösterir; `CODE_SEARCH_ENABLED=false` dizinlemeyi durdurur ve tablolar boşaltılabilir.
- **Yaygın terimler:** sorgu zaman sınırı ve sayım sınırıyla korunur. Ölçümde yavaş çıkarsa yan filtre sayımı ayrı ve sınırlı bir sorguya taşınır.
- **İlk dizin:** kurulumda tüm repoların dizinlenmesi zaman alır. Arayüz "dizinleniyor" der ve kuyruk sırayla işler.
