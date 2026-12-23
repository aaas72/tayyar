# Faz 4: Project ve Repository Uygulama Planı

> **Durum:** Onaylandı, uygulanıyor · **Tarih:** 2026-12-06 · **Onay:** ürün sahibi (Faz 3 onayı ve Faz 4 kararları 1–4)
> İlgili: [GIT_ENGINE_DESIGN](../architecture/GIT_ENGINE_DESIGN.md) · [SECURITY_ARCHITECTURE §4, §6, §7](../architecture/SECURITY_ARCHITECTURE.md) · [DATABASE_DESIGN §2.2](../architecture/DATABASE_DESIGN.md#22-organizasyon-repository-ve-erişim-faz-35) · [ADR-039](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-039) · [DEVELOPMENT_ROADMAP](DEVELOPMENT_ROADMAP.md#faz-4-project-ve-repository) · [PROJECT_STATUS](../PROJECT_STATUS.md)

Faz 4; diskte repo oluşturmayı, dosya tarayıcısını, README ve ham dosya sunumunu, repo ayarlarını, arşivlemeyi, silme ve geri yüklemeyi, sahiplik devrini ve proje ayarları ile proje silmeyi sağlar. Push, clone ve branch işlemleri Faz 5'tedir.

## 1. Kesin kararlar (ürün sahibi, 2026-12-06)

| # | Karar | Kayıt |
|---|---|---|
| 1 | Yeni repo isteğe bağlı olarak README ile başlatılır (platform ilk commit'i yazar) | [ADR-039](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-039) §1 |
| 2 | Silinen repo 30 gün `trash/`'te kalır; yalnızca `ADMIN` gerekçeyle geri yükler; sonra kalıcı silinir | ADR-039 §2 |
| 3 | Sahiplik devri: `OWNER` (repo oluşturabildiği hedefe) ve `ADMIN` (gerekçeyle, her yere) | ADR-039 §3 |
| 4 | Q3 açık kalır, başlangıç limitleri GIT_ENGINE §10 değerleri, ortam değişkeniyle ayarlanır | ADR-039 §8 |
| – | Disk yolu UUID'nin son 4 hex'inden (UUIDv7 düzeltmesi); ham dosya sunumu; `upload-archive` kapalı | [ADR-014](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-014), [ADR-020](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-020), [ADR-033](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-033) kabul |
| – | `repository.archive` izni (`OWNER`, `ADMIN` gerekçeyle); proje yalnızca aktif reposu yoksa silinir | ADR-039 §4–5 |

## 2. Git katmanı (`GitModule`, saf altyapı)

- **`GitRunner.run()`** (GIT_ENGINE §4): `spawn(GIT_BINARY, args, { shell: false })`, alt komut allowlist'i, sıfırdan kurulan ortam, `-c core.fsmonitor=false -c protocol.allow=never`, zaman aşımı (`SIGTERM`, 2 sn sonra `SIGKILL`), çıktı limiti, okuma semaforu (`GIT_READ_CONCURRENCY`, kuyruk taşarsa `503 git_busy`), stderr yalnızca kısaltılmış olarak loglanır. Başlangıçta `git --version` ≥ 2.45 kontrolü yapılır; değilse API açılmaz.
- **`GitInputValidator`** (GIT_ENGINE §5): branch/tag adı, tam OID, dosya yolu, ref + yol ayrıştırma. Kabul edilen her ref adının `git check-ref-format --branch` ile de geçerli olduğu, seed'li rastgele girdilerle test edilir.
- **`RepoStorage`**: UUID doğrulama, `repositories/<h[-4:-2]>/<h[-2:]>/<uuid>.git`, `tmp/`, `trash/`, `home/`; `path.resolve` sonucunun kök altında kaldığı kontrol edilir. Oluşturma: `tmp/`'de `init --bare --template=` + GIT_ENGINE §3.1 config'leri + (isteğe bağlı) README commit'i → `rename`.
- **`GitReader`**: ref listesi, ref çözümleme (`refs/heads/<ad>` önce, sonra `refs/tags/<ad>`, tam SHA), commit özeti (`log -1 -z`), dizin listesi (`ls-tree -z --long`), blob boyutu ve içeriği (`cat-file -s` / `cat-file blob`), README bulma.
- **Kural kontrolü:** `scripts/check-forbidden-apis.mjs`'e yeni kural eklenir: `child_process`'ten süreç başlatma yalnızca `apps/api/src/modules/git/git-runner.ts` ve test kodunda serbesttir.

Ortam değişkenleri (`.env.example`): `GIT_STORAGE_ROOT` (zorunlu, mutlak yol), `GIT_BINARY` (`/usr/bin/git`), `GIT_READ_TIMEOUT_MS` (30000), `GIT_READ_CONCURRENCY` (8), `GIT_VIEW_MAX_BYTES` (1 MiB), `GIT_RAW_MAX_BYTES` (20 MiB), `GIT_COMMITTER_NAME` (`Tayyar`), `GIT_COMMITTER_EMAIL` (`noreply@tayyar.invalid`).

## 3. API yüzeyi (`/api/v1`, Faz 4 eklemeleri)

| Uç | İzin | Açıklama |
|---|---|---|
| `GET /namespaces/creatable` | oturum | Çağıranın repo oluşturabildiği namespace'ler (kendi namespace'i + `MAINTAINER`+ olduğu projeler) |
| `POST /repos/:namespace` | `repository.create` | `{ slug, description?, defaultBranch?, initReadme? }`; slug çakışması `409 slug_taken` |
| `GET /repos?namespace=` | oturum | Faz 3 listesine namespace filtresi |
| `PATCH /repos/:ns/:repo` | `repository.settings` | `{ description }` |
| `POST /repos/:ns/:repo/archive`, `/unarchive` | `repository.archive` | `{ reason? }` |
| `POST /repos/:ns/:repo/transfer` | `repository.transfer` | `{ namespace, reason? }`; hedefte `repository.create` (override'da gerekmez) |
| `DELETE /repos/:ns/:repo` | `repository.delete` | `{ reason? }`; soft delete + `trash/` |
| `GET /repos/:ns/:repo/refs` | `repository.read` | Varsayılan branch, branch'ler, tag'ler |
| `GET /repos/:ns/:repo/tree?ref=&path=` | `repository.read` | Commit özeti + dizin girdileri (tür, mod, boyut); dizin başına en fazla 1000 girdi, fazlası `truncated: true` |
| `GET /repos/:ns/:repo/blob?ref=&path=` | `repository.read` | Metin içerik (≤ `GIT_VIEW_MAX_BYTES`), ikili/büyük işareti |
| `GET /repos/:ns/:repo/readme?ref=&path=` | `repository.read` | Dizindeki README |
| `GET /repos/:ns/:repo/raw/<ref>/<yol>` | `repository.read` | Ham dosya ([ADR-020](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-020) başlıkları); ref, en uzun eşleşen branch sonra tag önekidir; `GIT_RAW_MAX_BYTES` üstü `413`. Public adres `/raw/<ns>/<repo>/<ref>/<yol>` (geliştirmede Next.js, üretimde Nginx eşler) |
| `GET /admin/repos/deleted` | `ADMIN` | Çöpteki repolar ve kalıcı silinme tarihleri |
| `POST /admin/repos/:id/restore` | `ADMIN` | `{ reason }`; slug kullanılmışsa veya proje silinmişse `409` |
| `PATCH /projects/:slug` | `project.settings` | `{ name?, description? }` |
| `DELETE /projects/:slug` | `project.delete` | `{ reason? }`; aktif repo varsa `409 project_not_empty` |

Okuma uçları `api:read` PAT kabul eder; değiştiren uçlar yalnızca session ile çalışır. Yönetici erişim audit'i (`admin.repository.accessed`) Faz 3 guard'ı üzerinden tüm repo okuma uçlarında geçerlidir.

Audit eylemleri: `repository.created`, `repository.updated`, `repository.archived`, `repository.unarchived`, `repository.transferred`, `repository.deleted`, `repository.restored`, `repository.purged` (sistem), `project.updated`, `project.deleted`.

## 4. Web

- `/repos` (erişilebilir repolar, filtre, "Yeni repo"), `/repos/new` (namespace seçimi, slug, açıklama, varsayılan branch, README kutusu).
- `/<ns>/<repo>`, `/<ns>/<repo>/tree/<ref>/<yol>`, `/<ns>/<repo>/blob/<ref>/<yol>`: ref seçici, dizin listesi, README (sanitize), metin görüntüleyici (satır numaralı, escape), ikili/büyük dosyada "ham indir", görsel önizleme, arşiv uyarısı.
- `/<ns>/<repo>/settings`: açıklama, collaborator'lar, arşiv, devir, silme (repo adını yazarak onay). Yalnızca izinli bölümler gösterilir; asıl kontrol API'dedir.
- Proje sayfasına repolar listesi, proje ayarları ve proje silme; `/admin/repos` (çöpteki repolar, geri yükleme).

## 5. İş kalemleri

| ID | İş | Test |
|---|---|---|
| P4-01 | Kararların ADR ve dokümanlara işlenmesi, bu plan, `PROJECT_STATUS.md` | Link kontrolü |
| P4-02 | `GitRunner`, `GitInputValidator`, `RepoStorage`, config, Git sürüm kontrolü, forbidden-API kuralı | Unit + gerçek Git ile entegrasyon (allowlist, ortam, zaman aşımı, çıktı limiti, enjeksiyon, fuzz) |
| P4-03 | `GitReader` ve README ile başlatma (ilk commit) | Gerçek Git ile entegrasyon (fixture repolar: iç içe dizin, ikili, büyük, symlink, submodule, `/` içeren branch, annotated tag, `.gitattributes` sürücüleri) |
| P4-04 | Repo oluşturma API'si, `NamespaceResolver`, `GET /namespaces/creatable` | e2e |
| P4-05 | Gözatma API'si: refs, tree, blob, readme, raw | e2e (gizli repo `404`, yönetici audit'i, enjeksiyon seti, raw başlıkları) |
| P4-06 | Repo ayarları, arşivleme, sahiplik devri | e2e |
| P4-07 | Silme, `ADMIN` geri yükleme, çöp ve `tmp/` temizlik işi | e2e (saat enjeksiyonu ile 30 gün) |
| P4-08 | Proje ayarları ve silme | e2e |
| P4-09 | Web: repo listesi, oluşturma, kod tarayıcısı, README | Bileşen testleri (XSS payload seti) |
| P4-10 | Web: repo ayarları, proje ayarları, çöpteki repolar | Bileşen testleri + tarayıcı duman testi |
| P4-11 | `api` imajına `git`, Git storage volume'ü, Nginx `/raw/` eşlemesi, Next.js `/raw` rewrite'ı | `docker compose --profile full` ile doğrulama |
| P4-12 | `PROJECT_STATUS.md`, README, Faz 4 test raporu | – |

Migration beklenmiyor: Faz 3 tabloları Faz 4'ün ihtiyacını karşılıyor (`tayyar_app` `repositories` üzerinde `DELETE` yetkisine sahip). Yeni bağımlılıklar yalnızca web'de: `react-markdown`, `remark-gfm`, `rehype-sanitize` (README).

## 6. Tamamlanma kriterleri ve test eşlemesi

| # | Kriter | Beklenen |
|---|---|---|
| D1 | Diskte UUID yolu | Oluşturulan repo `repositories/<h[-4:-2]>/<h[-2:]>/<uuid>.git` yolunda, GIT_ENGINE §3.1 config'leriyle; yolda kullanıcı girdisi yok; `tmp/`'de artık kalmaz |
| D2 | Oluşturma yetkisi | Kendi namespace'i ve `MAINTAINER`+ olduğu proje: `201`; `DEVELOPER` `403`; üye olmayan proje ve başkasının namespace'i `404`; PAT `401`; slug çakışması `409` ve diskte artık dizin yok |
| D3 | README ile başlatma | İlk commit'te README var; author kullanıcı, committer platform; `is_empty=false` |
| D4 | Gizli repo | Eklenmemiş kullanıcı repoyu listede ve tüm uçlarda (metadata, refs, tree, blob, readme, raw) `404` olarak görür |
| D5 | Yönetici | `ADMIN`/`AUDITOR` tüm repoların içeriğini görür; erişim kimlik bilgisi + repo + gün başına bir kez audit'e düşer |
| D6 | Git girdi güvenliği | Enjeksiyon seti (`-` ile başlayan ref/yol, `--output=`, `$(...)`, `;`, NUL, `..`, mutlak yol, aşırı uzun) `400` döner ve yan etki yok; allowlist dışı alt komut çalışmaz; ortam temiz; zaman aşımı ve çıktı limiti süreci sonlandırır |
| D7 | XSS | README payload seti çalıştırılabilir içerik üretmez; dosya görüntüleyici HTML'i yazı olarak gösterir; raw yanıtları ADR-020 başlıklarıyla gelir (HTML/SVG/JS `text/plain`, ikili `attachment`, PNG/JPEG/GIF/WebP satır içi görsel) |
| D8 | Tarayıcı | İç içe dizin, metin, ikili, büyük dosya, symlink, submodule, boş repo, branch/tag/SHA ref'leri ve `/` içeren branch adları doğru gösterilir |
| D9 | Arşiv | `OWNER` ve gerekçeli `ADMIN` arşivler/çıkarır; `MAINTAINER` `403`; arşivli repo okunur, yazma izinleri yok |
| D10 | Devir | `OWNER` yalnızca oluşturabildiği hedefe, `ADMIN` gerekçeyle her yere taşır; hedefte slug çakışması `409`; disk yolu değişmez; eski adres `404`, yeni adres `200`; yeni sahibin collaborator satırı silinir |
| D11 | Silme ve geri yükleme | Silinen repo herkes için `404`, dizin `trash/`'te, slug yeniden kullanılabilir; yalnızca `ADMIN` gerekçeyle geri yükler (çakışmada `409`); 30 gün sonra dizin ve satır kalıcı silinir, audit kalır |
| D12 | Proje ayarları ve silme | Yalnızca `OWNER` (silmede gerekçeli `ADMIN` de); aktif repo varken `409`; silinen proje `404` |
| D13 | Audit | Her yaşam döngüsü eylemi aynı transaction'da audit'e yazılır |
| D14 | Tek karar noktası ve mevcut testler | Yeni rotaların tümü `@RequirePermission` veya açık işaret taşır (route kapsama testi); Faz 1–3 testleri geçer; CI yeşil |
