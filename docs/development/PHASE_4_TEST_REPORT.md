# Faz 4 Test Raporu: Project ve Repository

> **Tarih:** 2026-12-06 · **Kapsam:** P4-01 – P4-12 ([plan](PHASE_4_IMPLEMENTATION_PLAN.md), [ADR-039](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-039)) · **Durum:** Ürün sahibi onayı bekliyor. Faz 5'e geçilmedi.

## 1. Özet

Faz 4 kapsamının tamamı uygulandı ve test edildi:
- Git katmanı: `GitRunner` (kabuksuz, allowlist'li, temiz ortamlı, zaman aşımlı, çıktı limitli), `RepoStorage`, `GitReader`, `GitWriter`, `GitInputValidator`.
- Repo oluşturma: diskte UUID yolu, isteğe bağlı README ile ilk commit.
- Gözatma API'si: refs, tree, blob, README, raw.
- Repo ayarları, arşivleme, sahiplik devri, silme (30 gün çöp), `ADMIN` geri yükleme, kalıcı silme işi.
- Proje ayarları ve proje silme.
- Web: repo listesi ve oluşturma, kod tarayıcısı, README, repo ayarları (collaborator'lar dahil), proje ayarları, çöp ekranı.
- Docker: `api` imajında `git`, `git_storage` volume'ü, Nginx ve Next.js `/raw` eşlemesi.

Bu fazda migration yok. Faz 3 şeması yetti (`pnpm db:drift`: "No difference detected"). Yeni bağımlılıklar yalnızca web'de: `react-markdown` 10.1.0, `remark-gfm` 4.0.1, `rehype-sanitize` 6.0.0 (sürümler sabit, telemetri yok).

| Paket | Test | Sonuç |
|---|---|---|
| `scripts` (yasak API denetleyicisi; Faz 4: +1) | 5 | ✅ 5/5 |
| `packages/shared` (Faz 4: +55) | 82 | ✅ 82/82 |
| `apps/api` unit (Faz 4: +78) | 254 | ✅ 254/254 |
| `apps/api` e2e (gerçek PostgreSQL 18 ve gerçek `git` 2.54; Faz 4: +45) | 226 | ✅ 226/226 |
| `apps/web` (Faz 4: +26) | 92 | ✅ 92/92 |
| Tarayıcı duman testi (`apps/web/scripts/ui-smoke.mjs`, Chrome) | 17 adım | ✅ (bkz. §4) |
| Docker yığını (`docker compose --profile full`) | elle | ✅ (bkz. §5) |

`pnpm lint` (yasak API kontrolü dahil), `pnpm typecheck`, `pnpm db:drift` ve `pnpm build` temiz.

```bash
pnpm db:up && pnpm db:migrate
pnpm lint && pnpm test && pnpm test:e2e && pnpm build
```

## 2. Tamamlanma kriterleri (D1–D14) ve testler

`repos` = `apps/api/test/repos.e2e-spec.ts` (yaşam döngüsü, 26 test). `browse` = `apps/api/test/repo-browse.e2e-spec.ts` (gözatma, 19 test). Unit testler `apps/api/src/modules/git/` ve `repositories/` altında. Web testleri `apps/web/src/` altında.

| # | Kriter | Testler | Sonuç |
|---|---|---|---|
| D1 | Diskte UUID yolu | `repos` "creates a bare repository at the UUID path…" (yol, config, `HEAD`, yolda slug ve kullanıcı adı yok, `tmp/` boş); `repo-storage.spec` | ✅ |
| D2 | Oluşturma yetkisi | `repos` "in a project only MAINTAINER and OWNER create…", "nobody creates in someone else's personal namespace…", "refuses a PAT…", "answers 409 for a taken slug and leaves no directory", "two concurrent creations of the same slug" | ✅ |
| D3 | README ile başlatma | `repos` "initialises with a README: user as author, platform as committer" (`git log` ile author ve committer, `isEmpty=false`, `trunk` branch'i) | ✅ |
| D4 | Gizli repo | `browse` "outsiders get 404 everywhere" (refs, tree, blob, readme, raw); Faz 3 `access` liste testleri | ✅ |
| D5 | Yönetici | `browse` "ADMIN and AUDITOR read without membership; the access is audited once a day" | ✅ |
| D6 | Git girdi güvenliği | `browse` "refuses option-like, revision-syntax and traversal input", "shell syntax is never interpreted" (işaret dosyası oluşmaz), "pathspec magic is literal"; `git-runner.spec` (allowlist, temiz ortam, zaman aşımı → `SIGTERM` → `SIGKILL`, çıktı limiti, iptal); `git-input-validator.spec` (4 000 rastgele girdi `check-ref-format`'a karşı) | ✅ (not §6.2) |
| D7 | XSS | `browse` raw testleri (HTML/SVG/JS `text/plain`, ikili `attachment`, PNG `image/png`, her yanıtta `nosniff` + `CSP: sandbox` + `no-store`); `content-type.spec`; web `markdown.test` (script, olay işleyicisi, iframe, `javascript:`/`vbscript:`/`data:` yok), `repo.test` "shows HTML and SVG files as text"; duman testi (README'de `<img onerror>` çalışmaz) | ✅ |
| D8 | Tarayıcı | `browse` refs/tree/blob/README testleri (iç içe dizin, metin, ikili, büyük, symlink, submodule, boş repo, branch/tag/SHA, `feature/x`, `-rf`, `ü ş.txt`, 1000 girdide kesme); web `repo.test` (ref bölme, kodlama, görünüm türleri, boş ve gizli repo, `/tree` → `/blob` yönlendirmesi) | ✅ |
| D9 | Arşiv | `repos` "OWNER archives and unarchives…", "ADMIN archives only with a reason…" | ✅ |
| D10 | Devir | `repos` transfer testleri (5 test: proje hedefi, yetkisiz hedef `403`/`404`, `MAINTAINER` `403`, slug çakışması `409`, `ADMIN` gerekçeyle, collaborator satırı silinir, askıdaki kullanıcıya `409`) | ✅ |
| D11 | Silme ve geri yükleme | `repos` "OWNER deletes…", "MAINTAINER may not delete; ADMIN only with a reason", "only ADMIN lists and restores…", "a repository of a deleted project cannot be restored", "the hourly job purges after 30 days" | ✅ |
| D12 | Proje ayarları ve silme | `repos` project testleri (5 test; eşzamanlı oluşturma ve silme dahil) | ✅ |
| D13 | Audit | Her yaşam döngüsü testi audit satırını aynı transaction'da kontrol eder (`repository.*`, `project.updated`, `project.deleted`, `repository.purged` `SYSTEM` aktörüyle) | ✅ |
| D14 | Tek karar noktası, mevcut testler | `route-coverage.spec` (yeni beş controller dahil, 26 test); Faz 1–3 testlerinin tamamı geçiyor; CI | ✅ |

## 3. Mutasyon kontrolleri

Koruma kodunu bilerek bozdum. Ardından ilgili testlerin başarısız olup olmadığını kontrol ettim. Her denemeden sonra kod geri alındı.

| # | Bozulan koruma | Sonuç |
|---|---|---|
| M1 | Raw yanıtından `CSP: sandbox` kaldırıldı | 2 test başarısız ✅ |
| M2 | `GIT_LITERAL_PATHSPECS` kaldırıldı ve `entryAt` ilk girdiyi aldı | 1 test başarısız ✅ |
| M3 | SVG `image/svg+xml` olarak sunuldu | 2 test başarısız ✅ |
| M4 | Repo oluşturmada proje satırı kilidi (`FOR SHARE`) kaldırıldı | Eşzamanlılık testi 3/3 çalıştırmada başarısız (silinmiş projede aktif repo kaldı) ✅ |
| W1 | README'de `rehype-sanitize` kaldırıldı | 1 test başarısız ✅ |
| W2 | README'de URL dönüşümü (`defaultUrlTransform`) kaldırıldı | **Testler geçti.** `rehype-sanitize` da `javascript:`/`data:` adreslerini siliyor. İki katmanlı savunmada tek katmanın kaldırılması bu yüzden görünmüyor. W1 ile birlikte bakıldığında iki katman da en az bir testle korunuyor |
| W3 | Kod satırları `dangerouslySetInnerHTML` ile basıldı | 1 test başarısız ✅ |

Faz sırasında testlerin yakaladığı gerçek hatalar:
- `logs.e2e` temizlik işlerini gerçekten çalıştırıyordu. Bu da paralel koşan `scheduler.e2e`'nin kendi sayımını bozuyordu. Artık saat bir yüzyıl geri alınarak, hiçbir satır silinmeden çalışıyor.
- `SIGKILL` testi, `TERM` tuzağı kurulmadan zaman aşımı tetiklenebildiği için yük altında kararsızdı.
- Web proxy matcher'ı `api` ile başlayan her yolu CSP dışında bırakıyordu (örneğin `api` ile başlayan bir namespace). Artık yalnızca `/api/` ve `/raw/` hariç tutuluyor.

## 4. Tarayıcı duman testi (P4-10)

Testi gerçek Chrome headless üzerinde, gerçek CSP altında çalıştırdım. Ortam: `next start` (production build) ve ayrı portta çalışan yerel API (zamanlayıcı kapalı, geliştirici API'sine dokunulmadı).

```bash
node apps/web/scripts/ui-smoke.mjs http://127.0.0.1:3020 <admin> <parola>
```

17 adımın tamamı geçti. Faz 4 adımları:
- `ADMIN` (projede `OWNER`), açıklamasına `<img onerror>` koyduğu ve README ile başlattığı repoyu `/repos/new?namespace=…` üzerinden oluşturur. README başlığı görünür, HTML işlenmez, işleyici çalışmaz. Dosya görünümünde "Kaynak" payload'u düz yazı olarak gösterir.
- `/raw/…/README.md`, Next.js rewrite'ı üzerinden `text/plain`, `CSP: sandbox` ve `nosniff` ile gelir.
- İkinci repo ayarlar sayfasından adı yazılarak silinir, `/admin/repos` çöpünde görünür ve gerekçeyle geri yüklenir.
- `DEVELOPER` proje sayfasında repoyu görür, kod tarayıcısını kullanır, "Ayarlar" sekmesini görmez, ayarlar sayfası "yetkiniz yok" der.

CSP ihlali ve beklenmeyen konsol hatası çıkmadı (0). Test için oluşturulan geçici `ADMIN` hesapları test sonrasında askıya alındı ve oturumları kapatıldı. Collaborator bölümü eklendikten sonra test bir kez daha çalıştırıldı (17/17, 0 ihlal).

## 5. Docker yığını (P4-11)

- **İmaj:** `api` imajında `git` 2.54.1 var. `/srv/git` `10001:0700`. Yeni volume bu sahiplikle başlar ve salt okunur kök dosya sisteminde yazılabilir. CI bunu kontrol eden bir adım içeriyor.
- **Nginx `/raw/`:** Gerçek `nginx.conf`, iki yankı konteyneriyle denendi. `ü ş.txt` ve `%2F` kodlamaları API'ye aynen ulaşıyor. Sorgu dizesi (`?token=…`) düşüyor. Eksik yol `404` dönüyor. Kodlanmış `..%2f` API'ye kadar gidiyor ve API onu `400` ile reddediyor (e2e testi var).
- **`docker compose --profile full`:** Postgres'e dokunmadan yalnızca `api`, `web` ve `nginx` servisleri başlatıldı. Nginx (`:8080`) üzerinden şu akış çalıştı:
  - giriş
  - README ile repo oluşturma (konteynerde `git`)
  - tree
  - `/raw` (`text/plain`, `sandbox`)
  - sayfa (nonce CSP)
  - silme (dizin `trash/`'e taşındı)

  Ardından servisler ve test volume'ü kaldırıldı, geçici kullanıcı askıya alındı.

## 6. Bilinen sınırlar

1. **Push ve clone yok (Faz 5).** Repolara içerik şimdilik yalnızca README ile başlatma üzerinden girer. Gözatma testleri, test kodunun `git` ile hazırladığı fixture repolarla yapılır. Arşivli repoda push'u engelleyen kural izin matrisinde hazır, ancak push yolu Faz 5'te yazılacak.
2. **D6 ayrıntısı:** Git ref veya dosya adında geçerli olan kabuk karakterleri (`;ls`, `$(…)`) `400` değil, aranan ad bulunamadığı için `404` döner. Hiçbir değer kabuktan geçmediği için yan etki yoktur (işaret dosyası testi). `-` ile başlayan, `..`, `:`, `^`, `~`, boşluk, NUL içeren ve aşırı uzun değerler `400` döner.
3. **Commit geçmişi, diff ve arama bu fazda yok** (plan kapsamı dışında). Dizin görünümü yalnızca ref'in son commit özetini gösterir.
4. **Limitler varsayılan değerlerde (Q3 açık):** görüntüleme 1 MiB, raw 20 MiB, dizin 1000 girdi, eşzamanlı okuma 8. Hepsi env ile değiştirilebilir.
5. **Devirden sonra eski adres yönlendirilmez** (`404`, D10 gereği).
6. **Proje geri yükleme yok** (ADR-039 §5). Silinen projenin slug'ı ayrılmış kalır.
7. **Collaborator'ın kendi isteğiyle ayrılması** API'de var, ancak web arayüzünde yok. Ayarlar sayfası yalnızca yönetme yetkisi olanlara açık.
8. **Raw yanıtı Nginx arkasında iki CSP başlığı taşır:** API'nin `sandbox` politikası ve Nginx'in temel politikası. Tarayıcı ikisini birden uygular. Bu bilinçli bir tercih: `location` içinde `add_header` kullanılırsa sunucu düzeyindeki güvenlik başlıkları düşerdi.
9. **Next.js parametre kodlaması:** Next.js 16.4.6 catch-all segmentleri kodlanmış (kanonik) biçimde veriyor (kaynakta doğrulandı). Web her segmenti bir kez çözer. Bu davranış Next.js sürümüyle değişirse `%` içeren dosya adlarında sorun çıkabilir; `repo.test` bu varsayımı sabitliyor.
10. **Duman testi ve Docker yığını doğrulaması CI'da çalışmaz** (Chrome ve çalışan yığın gerektirir). İkisi de elle çalıştırıldı.

## 7. CI

GitHub Actions `CI` iş akışı bu fazın her commit'inde çalıştı: lint, unit, e2e (PostgreSQL servisiyle, Ubuntu'daki `git` ile), build, Docker imajları (non-root ve Git kontrolü), gitleaks. Arka arkaya yapılan push'larda eski çalıştırma iptal edilir; son çalıştırmanın sonucu aşağıda.

Son kod commit'i `12eaad9` için çalıştırma 47641911981: **üç iş de başarılı** (lint/typecheck/test/build, Docker imajları ve imajdaki Git kontrolü, gitleaks).
