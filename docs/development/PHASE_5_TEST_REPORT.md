# Faz 5 Test Raporu: Git Engine

> **Tarih:** 2026-12-06 · **Kapsam:** P5-01 – P5-12 ([plan](PHASE_5_IMPLEMENTATION_PLAN.md), [ADR-040](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-040)) · **Durum:** Ürün sahibi onayı bekliyor. Faz 6'ya geçilmedi.

## 1. Özet

Faz 5 kapsamının tamamı uygulandı ve test edildi. Git yeniden yazılmadı: protokolü sistemdeki `git upload-pack` / `git receive-pack` konuşuyor. Platform kimlik, yetki, hook, audit ve web katmanını sağlıyor.

- **HTTPS (Smart HTTP):** `/git/<ns>/<repo>.git/...` üzerinden clone, fetch ve push (protokol v0 ve v2). Kimlik doğrulama Basic `kullanıcı:PAT` ile, PAT'te `repository:read` / `repository:write` scope'u gerekiyor. Nginx yalnızca üç Smart HTTP yolunu API'ye eşliyor.
- **SSH:** `git-ssh` container'ında root olmadan çalışan OpenSSH (`2222`). Key'ler `AuthorizedKeysCommand` ile iç API'den okunuyor; `tayyar-serve` forced command'ı yalnızca `git-upload-pack` ve `git-receive-pack`'e izin veriyor. Shell, port yönlendirme ve `git-upload-archive` yok.
- **Hook'lar:** pre-receive ve post-receive (Node, platform dizininden, repo config'i ne derse desin). Kurallar: tag için `MAINTAINER`, varsayılan branch silinemez, yalnızca `refs/heads` ve `refs/tags`, arşivli repo, yazma dondurma, disk eşiği. İç API'ye ulaşılamazsa push reddediliyor. Her push audit'e yazılıyor.
- **İç API:** Ayrı Nest uygulaması ve listener (`:3101`). Public listener'da `/internal` yok. Container'da yalnızca `gitint` ağında.
- **REST API:** SSH key'leri, branch'ler (CAS ile oluştur/sil), varsayılan branch değişimi, commit geçmişi (sayfalı, yol filtreli), commit detayı ve diff, karşılaştırma. Repo yanıtında clone adresleri.
- **Web:** Clone kutusu (HTTPS/SSH), boş repo talimatı, Commit'ler, commit detayı ve diff, Branch'ler, Karşılaştır sekmeleri, SSH key ayarları, PAT formunda Git scope'ları, ayarlarda varsayılan branch.
- **Docker:** `git-ssh` servisi, `gitint` ağı, kalıcı host key volume'ü, Nginx Git eşlemesi.

Tek migration: `ssh_keys` (`pnpm db:drift`: "No difference detected"). Yeni npm bağımlılığı yok. SSH key ayrıştırma ve HMAC `node:crypto` ile yapılıyor. `git-ssh` imajına Alpine paketleri `openssh-server` ve `openssh-keygen` eklendi.

| Paket | Test | Sonuç |
|---|---|---|
| `scripts` (yasak API denetleyicisi; Faz 5: +1) | 6 | ✅ 6/6 |
| `apps/git-ssh` (forced command ayrıştırıcısı, argv, ortam; yeni) | 24 | ✅ 24/24 |
| `packages/shared` | 82 | ✅ 82/82 |
| `apps/api` unit (Faz 5: +52) | 306 | ✅ 306/306 |
| `apps/api` e2e (gerçek PostgreSQL 18, gerçek `git` 2.54 istemci ve sunucu; Faz 5: +82) | 308 | ✅ 308/308 |
| `apps/web` (Faz 5: +16) | 108 | ✅ 108/108 |
| Tarayıcı duman testi (`apps/web/scripts/ui-smoke.mjs`, Chrome) | 21 adım | ✅ (bkz. §4) |
| Docker yığını (`docker compose --profile full`, gerçek `sshd`) | 19 + 6 adım | ✅ (bkz. §5) |
| CI: `git-ssh` imajıyla gerçek `sshd` duman testi | 5 adım | ✅ (bkz. §7) |

`pnpm lint` (yasak API kontrolü dahil), `pnpm typecheck`, `pnpm db:drift` ve `pnpm build` temiz.

```bash
pnpm db:up && pnpm db:migrate
pnpm lint && pnpm test && pnpm test:e2e && pnpm build
```

## 2. Tamamlanma kriterleri (E1–E14) ve testler

e2e dosyaları `apps/api/test/` altında: `git-http` (22), `git-hooks` (14), `git-ssh` (12), `ssh-keys` (12), `branches` (10), `history` (12).

| # | Kriter | Testler | Sonuç |
|---|---|---|---|
| E1 | HTTPS clone, fetch, push | `git-http`: boş repoya ilk push, v0 ve v2 clone, v2 yetenek ilanı, fetch + branch push + silme, gzip gövde. `git-hooks`: ilk push varsayılan branch'i ve `is_empty`'yi ayarlar. Duman testi: push edilen içerik web'de görünür | ✅ |
| E2 | SSH | `git-ssh`: gerçek `git` + sahte `ssh` betiği ile `tayyar-keys` ve `tayyar-serve` üzerinden clone, fetch, push (v0, v2), scp biçimli adres, API'nin `cloneUrls.ssh`'inden clone. Gerçek `sshd`: CI duman testi ve Docker yığını (§5, §7) | ✅ |
| E3 | HTTPS yetki | `git-http`: kimliksiz `401` + `WWW-Authenticate` (var olan ve olmayan repo aynı), yanlış PAT / sahibi olmayan kullanıcı adı / hesap parolası `401`, cookie ve Bearer yok sayılır, `api:*` PAT reddi, `repository:read` ile push `403`, yabancıya gizli ve olmayan repo aynı `404`, `REPORTER` push `403` + `git.push.rejected` audit'i, arşivli repo, kapsam dışı `ADMIN` erişimi audit'li | ✅ |
| E4 | Askıya alma | `git-http`: askıya alınan kullanıcının PAT'i anında `401`. `git-ssh` ve `ssh-keys`: askıdaki kullanıcının key'i döndürülmez, SSH girişi reddedilir | ✅ |
| E5 | Hook kuralları | `git-hooks`: `DEVELOPER` tag push edemez, `MAINTAINER` eder; repo config başka hook dizinine işaret etse de platform hook'ları çalışır; varsayılan branch silinemez; yalnızca branch ve tag; yazma dondurma ve disk eşiği mesajla reddeder; iç API'ye ulaşılamazsa push reddedilir (fail closed); eksik, sahte, süresi dolmuş hook token'ı; push sırasında token iptali veya arşivleme; geçersiz gövde; repo dışı karantina yolu. `git-ssh`: SSH push'larında da aynı hook'lar | ✅ |
| E6 | Push audit'i | `git-hooks`: `git.push` (ref, eski/yeni SHA, kimlik bilgisi türü), force push bayrağı, `pushed_at`, `is_empty` | ✅ |
| E7 | Enjeksiyon | `git-ssh`: `git-upload-archive`, `;`, `$()`, `--upload-pack=`, `-` ile başlayan yol, `..`, mutlak yol, tırnak kaçırma, fazla argüman reddedilir; işaret dosyası oluşmaz. `apps/git-ssh` unit (24). `git-http`: dumb HTTP ve bilinmeyen servis `404`/`403`, Git `Content-Type`'ı olmayan `POST` `415`, `/api` altında yok, düşmanca adlar yan etkisiz `404` | ✅ |
| E8 | İç API | `git-hooks`: public listener'da `/internal` `404`. `ssh-keys`: iç uçlar token'sız / yanlış token ile `401`, token tanımsızsa her istek `401`. Docker yığını: `:3101` nginx ve web'den erişilemez, git-ssh'ten erişilir (§5) | ✅ |
| E9 | SSH key'leri | `ssh-keys`: ekle/listele/sil, desteklenmeyen tür, RSA < 2048, bozuk key ve yapıştırılmış özel anahtar `400`, aynı key ikinci hesaba `409`, parmak izi `ssh-keygen -lf` ile aynı, audit. Web: `ssh-keys.test.tsx` | ✅ |
| E10 | Branch'ler | `branches`: CAS ile oluştur/sil (`409 ref_changed`), D/F çakışması, geçersiz ad ve başlangıç noktası, varsayılan branch silinemez, varsayılan branch değişimi (`HEAD` + DB + audit), `REPORTER` `403`, `DEVELOPER` varsayılanı değiştiremez, PAT scope'ları, yazma dondurma `503`, arşivli repo `403` | ✅ |
| E11 | Geçmiş ve diff | `history`: sayfalı geçmiş (cursor, yol filtresi), commit detayı (ekleme, silme, rename, ikili), kök commit, kısa id, karşılaştırma (ileride/geride, merge-base yok), limit aşımında özet; `.gitattributes` diff sürücüsü ve textconv çalışmaz (işaret dosyası). `git-diff.spec` (gerçek `git` dahil) | ✅ |
| E12 | Web | `history.test.tsx` (16), `ssh-keys.test.tsx`, `repo.test.tsx`, `security-settings.test.tsx` (PAT formunda Git scope'ları). Diff ve commit mesajındaki HTML yazı olarak görünür. Duman testinde 0 CSP ihlali | ✅ |
| E13 | Kalıcılık ve limitler | Docker yığını: `git-ssh` yeniden oluşturulunca host key parmak izi aynı. `git-http`: `GIT_PUSH_MAX_BYTES` üstündeki push reddedilir, ref değişmez. `byte-limit.spec`: HTTP gövde sınırı ve gzip bombası. `git-runner.spec`: hareketsiz transport ve kopan istemci süreci sonlandırır | ✅ |
| E14 | Mevcut testler | Faz 1–4 testlerinin tamamı geçiyor. `BranchesController`, `HistoryController` ve `GitHttpController` route kapsama testinde. CI yeşil (§7) | ✅ |

## 3. Mutasyon kontrolleri

Testlerin gerçekten koruduğunu görmek için kritik kurallar tek tek bozuldu, testler çalıştırıldı, sonra kod geri alındı.

| # | Bozulan kural | Sonuç |
|---|---|---|
| M1 | pre-receive tag kuralı kapatıldı | `git-hooks`: 2 test kırıldı (`DEVELOPER` tag push'u, hooksPath testi) |
| M2 | HTTP `receive-pack`'ten `-c core.hooksPath` kaldırıldı | `git-hooks`: repo config başka yere işaret ettiğinde tag push'u kabul edildi, 1 test kırıldı |
| M3 | `tayyar-serve`'den `core.hooksPath` zorlaması kaldırıldı | 1 unit test + SSH hook e2e testi kırıldı. İlk denemede e2e yakalamamıştı (repo config zaten doğru yeri gösteriyordu); repo config'ini değiştiren test eklendi |
| M4 | Forced command `git-upload-archive`'e izin verdi | unit + e2e enjeksiyon testi kırıldı |
| M5 | Branch silmede `expectedOid` yok sayıldı (CAS yok) | "deletes with compare-and-swap" kırıldı |
| M6 | Varsayılan branch silme yasağı kaldırıldı | 6 test kırıldı (`main` silindi, sonraki testler zincirleme) |
| M7 | Diff'ten `--no-ext-diff` / `--no-textconv` kaldırıldı | `.gitattributes` testi kırıldı (işaret dosyası oluştu) |
| M8 | Diff satır limiti kapatıldı | 1 e2e + 1 unit kırıldı |
| M9 | `DiffView` satırı `dangerouslySetInnerHTML` ile basıldı | 2 web testi kırıldı (DiffView XSS, commit detayı) |
| M10 | `receive-pack`'ten `-c receive.maxInputSize` kaldırıldı | push boyutu e2e testi kırıldı |

## 4. Tarayıcı duman testi (P5-09, P5-10)

`apps/web/scripts/ui-smoke.mjs`, üretim derlemesi + Chrome, geçici `ADMIN` hesabıyla (test sonunda askıya alındı). Faz 1–4 adımlarına ek Faz 5 adımları:

1. Web arayüzünden `repository:write` PAT oluşturma.
2. Kimliksiz `git ls-remote` reddi; web origin'i üzerinden gerçek `git` ile clone ve push.
3. Clone kutusu, Branch'ler, Commit'ler, commit detayı (commit mesajındaki `<img onerror>` yazı olarak görünür, çalışmaz), Karşılaştır.
4. SSH key ekleme ve parmak izinin görünmesi; branch silme.

Sonuç: 21/21 adım geçti, **0 CSP ihlali**.

## 5. Docker yığını (P5-11)

`docker compose --profile full` (dev override ile `127.0.0.1:8080` ve `127.0.0.1:2222`), gerçek `git` ve `ssh` istemcisi, geçici kullanıcı (test sonunda askıya alındı, test repoları çöpe taşındı):

| Kontrol | Sonuç |
|---|---|
| Repo yanıtında clone adresleri (`APP_ORIGINS` ve `GIT_SSH_URL`'den) | ✅ |
| Nginx üzerinden kimliksiz `ls-remote` reddi | ✅ |
| Nginx üzerinden HTTPS push, 12 MiB sıkıştırılamaz dosya push'u (genel 10 MiB gövde sınırının üstünde) | ✅ |
| Nginx üzerinden v2 clone | ✅ |
| Dumb HTTP yolu (`/repo.git/HEAD`) ve `/internal/*` `404` | ✅ |
| Gerçek `sshd` üzerinden v2 clone, push ve tag push | ✅ |
| Geçmişte HTTPS ve SSH push'ları birlikte; post-receive varsayılan branch'i ayarladı | ✅ |
| Komutsuz giriş mesajla reddedilir (shell yok), keyfi komut çalışmaz, `git-upload-archive` reddedilir, port yönlendirme reddedilir, bilinmeyen key giriş yapamaz | ✅ |
| `:3101` nginx'ten (`api-internal` çözülmez, IP'ler zaman aşımı / bağlantı reddi) ve web'den (ağa erişim yok) erişilemez; git-ssh'ten erişilir (token'sız `401`) | ✅ |
| `git-ssh` container'ı yeniden oluşturulunca host key parmak izi aynı, yeniden üretilmez | ✅ |
| `git-ssh`: UID 10001, salt okunur kök, `cap_drop: ALL` | ✅ |
| `pnpm stack:up` / `stack:down` `.env`'deki token ile doğrudan çalışır | ✅ |

Bu doğrulama sırasında bir hata bulundu: iç Nest uygulamasına verilen `logger` seçeneği Nest'in global log seviyesini değiştiriyor ve ana API'nin bilgi loglarını (ör. "Internal API listening") susturuyordu. Seçenek kaldırıldı.

## 6. Bilinen sınırlar

1. **TLS yok (Faz 10).** "HTTPS" clone adresi geliştirmede `http://`. Basic kimlik bilgileri TLS olmadan ağda açık gider; üretimde TLS zorunlu.
2. **Merge request, kod inceleme ve korumalı branch kuralları yok** (Faz 6 ve sonrası). Branch koruması şimdilik yalnızca "varsayılan branch silinemez" ve rol kuralları.
3. **Tag yönetimi web'de yok.** Tag'ler yalnızca push ile oluşturulur ve silinir (`MAINTAINER`).
4. **Arşiv (zip/tar) indirme yok.** `git-upload-archive` bilinçli olarak kapalı (ADR-033); web/API üzerinden arşiv indirme sonraki fazlara kaldı.
5. **Diff görünümü sade:** sözdizimi renklendirme, kelime düzeyinde diff ve yan yana görünüm yok. Limitler: 300 dosya, 5000 satır, 2 MiB; aşılınca dosya özetle gösterilir. Karşılaştırma en fazla 250 commit listeler; branch listesi 1000 ile sınırlı.
6. **Hook token anahtarı süreç başına.** API, bir push sürerken yeniden başlatılırsa o push reddedilir; tekrar denemek yeterli. Tek API örneği varsayılıyor.
7. **HTTP gövde sınırı (413) e2e'de tetiklenmiyor:** git kendi `receive.maxInputSize` sınırında daha önce duruyor. Bu ikinci katman unit testle (gzip bombası dahil) doğrulandı.
8. **Limitler varsayılan değerlerde (Q3 açık):** push 2 GiB, hareketsizlik zaman aşımı 10 dk, eşzamanlı transport 8, disk eşiği 1 GiB. Hepsi env ile ayarlanır.
9. **Git LFS yok** (Q6, kapsam dışı).
10. **Tarayıcı duman testi ve tam Docker yığını doğrulaması CI'da çalışmaz** (Chrome ve çalışan yığın gerekir); elle çalıştırıldı. CI'da `git-ssh` imajı gerçek `sshd` ile ama sahte iç API'ye karşı test ediliyor.
11. **Geliştirme ortamında (`pnpm dev`) SSH yok.** `git-ssh` yalnızca Docker yığınında çalışır; `GIT_SSH_URL` boşken arayüz SSH adresi göstermez.

## 7. CI

GitHub Actions `CI` iş akışı her commit'te çalışıyor: lint, unit, e2e (PostgreSQL servisi, gerçek `git` istemcisiyle HTTPS ve SSH forced command), build, Docker imajları (non-root, API ve `git-ssh` imajlarında aynı Git sürümü, `git-ssh` token'sız başlamaz, `sshd -t`, sağlık kontrolü), `infrastructure/git-ssh/smoke.mjs` ile gerçek `sshd` duman testi (push, v2 clone, reddedilen repoda API mesajı, keyfi komut reddi, UID 10001) ve gitleaks.

Faz 5'in tüm kod commit'lerinde CI çalıştı. `5c5da2c` ve `ffdada2`'de `git-ssh` duman testi Linux runner'da kırıldı: geçici dizin 0700 izinliydi, sahibi runner kullanıcısıydı, bu yüzden stub API container'ı (UID 10001) mount edilen açık anahtarı okuyamadı ve her giriş reddedildi. macOS'ta Docker Desktop bu izinleri yok saydığı için yerelde görülmemişti. `9779ad1`'de anahtar mount yerine ortam değişkeniyle geçirildi.

Son kod commit'i `9779ad1` için çalıştırma 47653629956: **üç iş de başarılı** (lint/typecheck/test/build; Docker imajları, imaj kontrolleri ve gerçek `sshd` duman testi; gitleaks).
