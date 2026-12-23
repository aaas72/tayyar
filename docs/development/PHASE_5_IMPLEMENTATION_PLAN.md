# Faz 5: Git Engine Uygulama Planı

> **Durum:** Onaylandı, uygulanıyor · **Tarih:** 2026-12-06 · **Onay:** ürün sahibi (Faz 4 onayı, "GitHub benzeri bir sistem")
> İlgili: [GIT_ENGINE_DESIGN §4, §8, §9](../architecture/GIT_ENGINE_DESIGN.md) · [SECURITY_ARCHITECTURE §5.4, §8](../architecture/SECURITY_ARCHITECTURE.md) · [SYSTEM_ARCHITECTURE §7.2–7.3](../architecture/SYSTEM_ARCHITECTURE.md) · [ADR-012](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-012) · [ADR-013](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-013) · [ADR-027](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-027) · [ADR-032](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-032) · [ADR-040](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-040) · [DEVELOPMENT_ROADMAP](DEVELOPMENT_ROADMAP.md#faz-5-git-engine) · [PROJECT_STATUS](../PROJECT_STATUS.md)

Faz 5, repolara gerçek `git` istemcisiyle HTTPS ve SSH üzerinden erişimi (clone, fetch, push), push kontrollerini (hook'lar), SSH key yönetimini, branch işlemlerini, commit geçmişini, diff'i ve karşılaştırmayı getirir. Git protokolünü `git` konuşur; platform kimliği, yetkiyi, hook'ları ve audit'i sağlar. Pull request Faz 6'da, branch koruma Faz 7'dedir.

## 1. Kararlar

Tümü [ADR-040](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-040)'ta gerekçesiyle:

| # | Karar |
|---|---|
| 1 | HTTPS ve SSH birlikte; SSH host portu `2222` |
| 2 | `sshd` root olmadan (`git`, UID 10001) container içi `2222`'de; key sorgusu ve SSH yetkilendirme tek paylaşılan secret (`GIT_SSH_INTERNAL_TOKEN`) |
| 3 | HTTPS: Basic `kullanıcı:PAT`, yeni scope'lar `repository:read` / `repository:write`; hesap parolası Git'te geçmez |
| 4 | Kimlik yok → `401`; repo yok/gizli → `404`; izin/scope yok, arşivli → `403`; `POST`'ta Git `Content-Type` zorunlu |
| 5 | İç API ayrı Nest örneği ve listener (`127.0.0.1:3101`, container'da yalnızca `gitint`) |
| 6 | Hook token'ı HMAC, süreç başına rastgele anahtar, 60 dk |
| 7 | Hook'lar süreç başlatmaz; force tespiti API'de, doğrulanmış quarantine yoluyla; `receive-pack` her zaman `-c core.hooksPath=<platform>` |
| 8 | pre-receive: yalnızca `refs/heads/*`, `refs/tags/*`; tag için `tag.create`; varsayılan branch silinemez; arşiv, yazma dondurma, disk eşiği; fail closed |
| 9 | post-receive: `git.push` audit, `pushed_at`, `is_empty`, varsayılan branch yoksa otomatik seçim |
| 10 | Yazma dondurma: `<GIT_STORAGE_ROOT>/write-freeze` dosyası; disk eşiği `GIT_MIN_FREE_BYTES` |
| 11 | Branch API: listele, oluştur, sil (CAS), varsayılan branch değiştir |
| 12 | Geçmiş, commit detayı, karşılaştırma; diff limitleri 300 dosya / 5 000 satır / 2 MiB |
| 13 | Clone adresleri: HTTPS `APP_ORIGINS[0]`, SSH `GIT_SSH_URL` (boşsa gösterilmez) |
| 14 | Q3 açık: push ≤ 2 GiB, transport hareketsizlik 10 dk, 8 eşzamanlı transport |

## 2. Akışlar

**HTTPS (ADR-012, ADR-032):** İstemci `/<ns>/<repo>.git/info/refs?service=…`, `/git-upload-pack`, `/git-receive-pack` çağırır. Nginx (geliştirmede Next.js) yalnızca bu üç deseni API'nin global `/api` öneki dışındaki `/git/<ns>/<repo>.git/…` rotalarına eşler, gövdeyi tamponlamaz. API Basic kimliği doğrular, repoyu çözer, `AccessPolicy` ile karar verir ve `GitRunner.stream()` ile `upload-pack`/`receive-pack --stateless-rpc`'yi istek ve yanıt akışına bağlar. `Git-Protocol: version=2` aktarılır.

**SSH (ADR-013, ADR-040 §2):** `sshd` → `AuthorizedKeysCommand tayyar-keys %f` → iç API `GET /internal/ssh/keys` → `restrict,command="tayyar-serve <keyId>"`. `tayyar-serve`, `SSH_ORIGINAL_COMMAND`'ı katı regex ile ayrıştırır, iç API `POST /internal/ssh/authorize` ile yetki, repo yolu ve hook token'ı alır, `git upload-pack`/`receive-pack`'i shell'siz ve temiz ortamla başlatır.

**Push (GIT_ENGINE §9):** `receive-pack` → `pre-receive` hook'u (stdin satırları + quarantine yolu) → iç API `POST /internal/hooks/pre-receive` → izin/ret ve mesaj → `post-receive` → `POST /internal/hooks/post-receive` → audit ve repo durumu.

## 3. API yüzeyi

| Uç | Yetki | Açıklama |
|---|---|---|
| `GET /git/:ns/:repo.git/info/refs?service=git-upload-pack` | Basic PAT `repository:read` + `repository.read` | Ref ilanı |
| `POST /git/:ns/:repo.git/git-upload-pack` | aynı | clone/fetch |
| `GET /git/:ns/:repo.git/info/refs?service=git-receive-pack` | Basic PAT `repository:write` + `repository.push` | |
| `POST /git/:ns/:repo.git/git-receive-pack` | aynı | push |
| `GET /api/v1/user/ssh-keys` | session | Kendi key'leri |
| `POST /api/v1/user/ssh-keys` | session | `{ title, key }`; tür ve uzunluk doğrulaması, global tekil parmak izi (`409`) |
| `DELETE /api/v1/user/ssh-keys/:id` | session | |
| `GET /api/v1/repos/:ns/:repo/branches` | `repository.read` | Branch'ler + son commit, varsayılan işaretli |
| `POST /api/v1/repos/:ns/:repo/branches` | `repository.push` | `{ name, from }` |
| `DELETE /api/v1/repos/:ns/:repo/branches/*name` | `repository.push` | `{ expectedOid? }`; varsayılan branch `409` |
| `PATCH /api/v1/repos/:ns/:repo` | `repository.settings` | `defaultBranch` alanı eklenir |
| `GET /api/v1/repos/:ns/:repo/commits?ref=&path=&cursor=` | `repository.read` | 50'lik sayfa |
| `GET /api/v1/repos/:ns/:repo/commits/:sha` | `repository.read` | Commit + diff |
| `GET /api/v1/repos/:ns/:repo/compare?base=&head=` | `repository.read` | Merge-base, ileride/geride, commit'ler, diff |
| İç: `GET /internal/ssh/keys?fingerprint=` | `GIT_SSH_INTERNAL_TOKEN` | authorized_keys satırı |
| İç: `POST /internal/ssh/authorize` | `GIT_SSH_INTERNAL_TOKEN` | `{ keyId, service, path }` → repo yolu + hook token |
| İç: `POST /internal/hooks/pre-receive`, `/post-receive` | hook token | |

Repo yanıtına `cloneUrls: { https, ssh }` eklenir. PAT oluşturmada `repository:read` / `repository:write` seçilebilir.

Audit eylemleri: `git.push`, `git.push.attempted`, `git.push.rejected`, `ssh_key.added`, `ssh_key.removed`, `branch.created`, `branch.deleted`, `repository.updated` (`defaultBranch`).

## 4. Web

- Repo sayfası: HTTPS/SSH clone kutusu; boş repoda "ilk push" talimatları.
- `/<ns>/<repo>/branches`: liste, oluştur, sil (izin varsa).
- `/<ns>/<repo>/commits/<ref>`: commit listesi (sayfalı); `/<ns>/<repo>/commit/<sha>`: commit detayı ve diff.
- `/<ns>/<repo>/compare/<base>...<head>`: karşılaştırma.
- Repo ayarları: varsayılan branch seçimi.
- `/settings/ssh-keys`: key ekleme, listeleme, silme. PAT formunda Git scope'ları.
- Diff görüntüleyici içeriği yazı olarak gösterir (escape), `dangerouslySetInnerHTML` yok.

## 5. İş kalemleri

| ID | İş | Test |
|---|---|---|
| P5-01 | ADR-040, bu plan, `PROJECT_STATUS.md` | Link kontrolü |
| P5-02 | `GitRunner.stream()` (transport havuzu, hareketsizlik zaman aşımı, istemci kopunca sonlandırma), hook ortam değişkenleri, config; PAT `repository:*` scope'ları | Unit + gerçek Git |
| P5-03 | Smart HTTP controller'ı, Basic kimlik doğrulama, gzip gövde, `/git` rotaları, Next.js rewrite | e2e: gerçek `git clone/fetch/push` (v0 ve v2), yetki matrisi, enjeksiyon |
| P5-04 | İç API listener'ı, hook token, hook betikleri, pre/post-receive servisleri, yazma dondurma, disk eşiği | e2e: ret kuralları, fail closed, sahte/süresi dolmuş token, audit |
| P5-05 | `ssh_keys` migration, SSH key API'si (ayrıştırma, parmak izi), iç SSH uçları | Unit (key ayrıştırma, `ssh-keygen` ile parmak izi eşitliği) + e2e |
| P5-06 | `apps/git-ssh`: `tayyar-keys`, `tayyar-serve`, `sshd_config`, giriş betiği, imaj | e2e: gerçek `git` + `core.sshCommand` ile `tayyar-serve` (v2), komut enjeksiyon seti; container'da gerçek `sshd` duman testi |
| P5-07 | Branch API'si ve varsayılan branch değiştirme | e2e (CAS, izinler, yazma dondurma) |
| P5-08 | Geçmiş, commit detayı, diff, karşılaştırma | Gerçek Git ile entegrasyon + e2e (limitler, rename, ikili, `.gitattributes` sürücüsü çalışmaz) |
| P5-09 | Web: clone kutusu, branch'ler, commit'ler, commit detayı, karşılaştırma, varsayılan branch | Bileşen testleri (diff XSS) |
| P5-10 | Web: SSH key sayfası, PAT Git scope'ları | Bileşen testleri + tarayıcı duman testi |
| P5-11 | Nginx Git eşlemesi, compose (`git-ssh`, `gitint`, host key volume'ü, iç listener), CI (imaj kontrolleri, SSH duman testi) | `docker compose --profile full`: HTTPS ve SSH clone/push, `:3101` nginx/web'den erişilemez, host key yeniden oluşturmada aynı |
| P5-12 | Test raporu, `PROJECT_STATUS.md`, README | – |

Migration: `ssh_keys` (id, user_id, title, fingerprint_sha256 unique, public_key, last_used_at, created_at). Yeni bağımlılık beklenmiyor (key ayrıştırma ve HMAC `node:crypto` ile; `git-ssh` imajına `openssh-server`).

## 6. Tamamlanma kriterleri ve test eşlemesi

| # | Kriter | Beklenen |
|---|---|---|
| E1 | HTTPS | Gerçek `git` ile clone, fetch ve push (protokol v0 ve v2); boş repoya ilk push varsayılan branch'i ayarlar; web'de push edilen içerik görünür |
| E2 | SSH | Gerçek `git` ile `tayyar-serve` üzerinden clone, fetch, push (v2); container'daki gerçek `sshd` ile clone/push |
| E3 | HTTPS yetki | Kimliksiz `401` + `WWW-Authenticate`; yanlış PAT veya kullanıcı adı `401`; `repository:read` PAT ile push `403`; `api:*` PAT Git'te reddedilir; yok/gizli repo aynı `404`; `REPORTER` push `403` ve `git.push.rejected` audit'i |
| E4 | Askıya alma | Askıya alınan kullanıcının PAT'i ve SSH key'i her iki transport'ta anında reddedilir |
| E5 | Hook kuralları | `DEVELOPER` tag push edemez, `MAINTAINER` eder; varsayılan branch silinemez; `refs/heads`, `refs/tags` dışı reddedilir; arşivli repo, yazma dondurma, disk eşiği mesajla reddeder; iç API'ye ulaşılamazsa push reddedilir; sahte, süresi dolmuş veya başka repoya ait hook token'ı reddedilir |
| E6 | Push audit'i | `git.push`: ref, eski/yeni SHA, force bayrağı, kimlik bilgisi türü; `pushed_at`, `is_empty` güncel |
| E7 | Enjeksiyon | SSH komut seti (`git-upload-archive`, `;`, `$()`, `--upload-pack=`, `-` ile başlayan yol, `..`, mutlak yol, tırnak kaçırma, fazla argüman) reddedilir ve yan etki yok; HTTP'de dumb HTTP ve bilinmeyen `service` `404`/`403`; Git `Content-Type`'ı olmayan `POST` reddedilir |
| E8 | İç API | `/internal` public listener'da yok (`404`); iç uçlar token'sız `401`; container'da `:3101` nginx ve web'den erişilemez |
| E9 | SSH key'leri | Ekle/listele/sil; desteklenmeyen tür, RSA < 2048, bozuk key `400`; aynı key ikinci hesaba `409`; parmak izi `ssh-keygen -lf` ile aynı; audit |
| E10 | Branch'ler | Oluştur/sil CAS ile (`409 ref_changed`); varsayılan branch silinemez; varsayılan branch değiştirilir (`HEAD` ve DB); `REPORTER` `403`, arşivli repo `403`, yazma dondurma `503` |
| E11 | Geçmiş ve diff | Sayfalı geçmiş (yol filtresi dahil), commit detayı (ekleme/silme/rename/ikili), karşılaştırma (ileride/geride), limit aşımında özet; `.gitattributes` diff sürücüsü çalışmaz |
| E12 | Web | Clone kutusu, branch'ler, commit'ler, diff, karşılaştırma, SSH key ve PAT ekranları; diff ve commit mesajında HTML yazı olarak görünür |
| E13 | Kalıcılık ve limitler | `git-ssh` yeniden oluşturulunca host key değişmez; push boyutu limiti; transport zaman aşımı süreci sonlandırır |
| E14 | Mevcut testler | Faz 1–4 testleri geçer; yeni rotalar route kapsama testinde; CI yeşil |
