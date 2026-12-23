# Faz 8 Test Raporu: Release

> **Tarih:** 2026-12-06 · **Kapsam:** P8-01 – P8-09 ([plan](PHASE_8_IMPLEMENTATION_PLAN.md), [ADR-044](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-044)) · **Durum:** Ürün sahibi onayı bekliyor. Faz 9'a geçilmedi.

## 1. Özet

Faz 8 kapsamının tamamı uygulandı ve test edildi.

- **Tag yetkisi (ADR-044 §1):** Tag oluşturma, taşıma ve silme push'ta (HTTPS, SSH) ve API/web'de `tag.create` ister (MAINTAINER ve üstü). Branch koruma kuralları yalnızca `refs/heads/*`'e uygulanır: `**` deseni ve `push_min_role: DEVELOPER` DEVELOPER'a tag yetkisi vermez. ADMIN override yok. **Çıkış kriteri karşılandı.**
- **Release'e bağlı tag'ler (§2):** Yayınlanmış bir release'in tag'i push'ta (HTTPS, SSH) ve API'de herkes için (OWNER dahil) taşınamaz ve silinemez; ret mesajla ve `git.push.rejected` audit'iyle. Release silinince tag serbest kalır.
- **Annotated tag'ler (§3):** Platformun yazdığı tag'ler `git tag -a -F -` ile annotated; tagger işlemi yapan kullanıcı. Var olan tag'in üzerine yazılmaz.
- **SemVer ve release'ler (§4–6):** Release tag'i `v` + SemVer 2.0.0 (şemada ve DB CHECK'inde). Taslak, yayın (yayında tag yoksa hedefte annotated tag yazılır, varsa ona bağlanır), düzenleme (yayınlanmışta yalnızca başlık, notlar, ön sürüm), silme (tag kalır). Taslakları yalnızca `release.manage` sahipleri görür. Ön sürüm bölümü olan sürüm her zaman ön sürüm. "Son sürüm" yayınlanmış kararlı en yüksek SemVer.
- **Release notları (§7):** Önceki SemVer tag'den (kararlı sürümde ön sürümler atlanır) bu yana merge edilen PR'lar ve merge olmayan commit'ler; limitler (aralık 1 000, PR 250, commit 250) ve Markdown kaçışı.
- **Arşiv indirme (§8):** `GET …/download?ref=&format=zip|tar.gz`, `git archive` ile (dış sıkıştırıcı yok), 1 saatlik dosya önbelleği, repo başına sıralı üretim, süre/boyut/eşzamanlılık limitleri, `413` / `503`.
- **Web:** Repo başlığında "Release'ler" sekmesi (Release'ler / Tag'ler); tag listesi (tür, tagger, release etiketi, zip/tar.gz, oluşturma ve silme formu); release listesi, ayrıntı, yeni/düzenle formu (SemVer ipucu, "Notları oluştur", Markdown önizleme, taslak/yayın); kod sayfasında "Kodu indir" menüsü; repo ana sayfasında son sürüm.

Tek migration: `20261206175636_phase8_releases` (`pnpm db:drift`: "No difference detected"). Yeni npm bağımlılığı yok.

| Paket | Test | Sonuç |
|---|---|---|
| `scripts` (yasak API denetleyicisi) | 6 | ✅ 6/6 |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `packages/shared` (Faz 8: +38) | 183 | ✅ 183/183 |
| `apps/api` unit (Faz 8: +22) | 381 | ✅ 381/381 |
| `apps/api` e2e (gerçek PostgreSQL, gerçek `git`; Faz 8: +45) | 491 | ✅ 491/491 |
| `apps/web` (Faz 8: +11) | 228 | ✅ 228/228 |
| Tarayıcı duman testi (`apps/web/scripts/ui-smoke.mjs`, Chrome, production build) | 26 adım | ✅ (bkz. §4) |
| Docker yığını (`docker compose --profile full`, nginx ve gerçek `sshd`) | 37 adım | ✅ (bkz. §5) |

`pnpm lint` (yasak API kontrolü dahil), `pnpm typecheck`, `pnpm db:drift` ve `pnpm build` temiz.

```bash
pnpm db:up && pnpm db:migrate
pnpm lint && pnpm test && pnpm test:e2e && pnpm build
```

## 2. Tamamlanma kriterleri (H1–H9) ve testler

Yeni e2e dosyaları `apps/api/test/` altında: `schema-phase8` (16), `tags` (9, gerçek HTTPS push), `releases` (9), `release-notes` (5, `git fast-import` ile 260 commit'lik aralık dahil), `archive` (6). Unit: `@tayyar/shared` `release.spec` (38: SemVer ayrıştırma ve öncelik, önceki tag seçimi, şemalar), `release-notes.spec` (3), `archive.service.spec` (2), runner'da arşiv (2), git-reader'da tag okuma/yazma. Web: `releases.test.tsx` (11).

| # | Kriter | Kanıt | Sonuç |
|---|---|---|---|
| H1 | Tag yetkisi | `tags`: API'de yazma yalnızca MAINTAINER ve üstü (DEVELOPER ve REPORTER `403`, ADMIN override yok, yabancı `404`); `**` deseni ve `push_min_role: DEVELOPER` olan kural varken DEVELOPER'ın gerçek HTTPS tag push'u reddediliyor, MAINTAINER kurala uyan adla tag push edebiliyor. Docker yığını: aynı ret gerçek nginx ve HTTPS üzerinden, API `403` | ✅ |
| H2 | Release tag'i | `tags`: yayınlanmış release'in tag'ini HTTPS ile taşıma ve silme OWNER için de reddediliyor (`git.push.rejected`, neden `release_tag`), taslak release tag'i korumuyor; API `409 tag_in_release`, release silinince silme geçiyor. Docker yığını: gerçek `sshd` ile silme ve taşıma, HTTPS ile taşıma reddedildi; tag yerinde kaldı; release silinince SSH ile silindi | ✅ |
| H3 | Annotated tag | `tags` ve `releases`: API'nin ve yayının yazdığı tag `tag` nesnesi, tagger kullanıcının görünen adı ve e-postası, mesaj olduğu gibi (boşsa tag adı; yayında release başlığı); var olan ad `409 tag_exists`, `a` varken `a/b` `409 ref_conflict`. git-reader unit testi gerçek git ile. Docker yığını: SSH ile fetch edilen platform tag'i annotated, tagger kullanıcı | ✅ |
| H4 | SemVer | `release.spec`: geçerli/geçersiz sürümler, öncelik (ön sürüm alanları, uzun sayılar, derleme yok sayılır); `releases`: geçersiz sürüm `400`, `-rc.1` hep ön sürüm (`prerelease: false` gönderilse de), "son sürüm" `v1.10.0` > `v1.9.0` ve ön sürüm/taslak sayılmıyor, ikinci sayfada da liste yanıtının `latest` alanında. `schema-phase8`: DB CHECK aynı deseni uyguluyor | ✅ |
| H5 | Release yaşam döngüsü | `releases`: taslak okuyucuya listede görünmüyor ve tekil `404`, tag oluşturmuyor; yayın tag'i hedefte yazıyor; mevcut tag'e bağlanma, farklı hedef `422 target_mismatch`, tag yokken hedefsiz `422 target_required`; taslağın tag'i bu arada push edildiyse yayında ona bağlanıyor; taslakta her alan, yayınlanmışta yalnızca başlık/notlar/ön sürüm (`422 release_published`), ikinci yayın `409 already_published`; silme tag'i bırakıyor; dondurmada tag gerektiren yayın `503`, arşivli repo `403`; PAT scope'ları; audit kayıtları (güncellemede yalnızca alan adları) | ✅ |
| H6 | Release notları | `release-notes`: kararlı sürümde önceki kararlı tag (ön sürümler atlanır), ön sürümde önceki ön sürüm, açık `previousTag` önce gelir, bilinmeyen `404`; aralıkta merge commit'i veya squash commit'i olan PR'lar ve doğrudan push ile merge edilenler, kapalı ve aralık dışı PR'lar yok, merge commit'leri listede yok; ilk sürüm tüm geçmiş; 260 commit'te 250 satır ve kısaltma notu; PR başlığı ve commit konusu Markdown kaçışıyla (`[link](javascript:…)` ve `<b>` metin olarak); yalnızca `release.manage` | ✅ |
| H7 | Arşiv | `archive`: zip ve tar.gz içerikleri (branch, `/` içeren branch, tag, commit id), `export-ignore`, `attachment` + `nosniff` + sandbox CSP + `Content-Length`; eşzamanlı 5 istek tek dosya, saatlik iş eski dosyaları siliyor; geçersiz sorgu `400`, bilinmeyen ref `404`; okuyucu ve `api:read` PAT indirebiliyor, yabancı `404`, anonim `401`, yalnızca Git scope'lu PAT `403`; boyut sınırında `413 archive_too_large` ve artık dosya yok. `archive.service.spec`: düşük diskte yeni üretim `503 storage_full` (önbellekteki dosya yine sunuluyor), repo kuyruğu dolunca `503 archive_busy`, aynı istekler tek üretim. Docker yığını: nginx üzerinden indirme, önbellekten aynı bayt | ✅ |
| H8 | Web | `releases.test.tsx` (11): tag listesi (tür, release etiketi, indirme bağlantıları, release tag'inde silme kapalı), tag oluşturma (yerel ad kontrolü, Türkçe `tag_exists`, seçilen hedef ve mesaj), okuyucuda form/silme yok; release kartları (son sürüm, ön sürüm, taslak, "tag yayında oluşturulacak"), yayınlama, silme; form (SemVer ipucu, yeni tag için hedef, mevcut tag için hedef yok, not oluşturma ve önizleme, ön sürüm zorunluluğu, taslak kaydetme, yayınlanmışı düzenlerken yalnızca izinli alanlar, yetkisiz kullanıcıya mesaj); indirme menüsü bağlantıları kodlanmış. XSS: tag mesajı, release başlığı ve notlar yalnızca metin veya sanitize Markdown (`javascript:` bağlantı yok). Tarayıcı duman testi: 0 CSP ihlali | ✅ |
| H9 | Mevcut testler | Faz 1–7 testlerinin tamamı geçiyor (zamanlanmış işlerin listesini doğrulayan test yeni `archive-cache` işiyle güncellendi); `TagsController`, `ReleasesController`, `ArchiveController` route kapsama testinde; CI yeşil (bkz. §7) | ✅ |

## 3. Mutasyon kontrolleri

Kritik kontroller bilerek bozuldu, ilgili test dosyası çalıştırıldı, kod geri alındı (geçici betikle; betik commit'lenmedi, geri alındıktan sonra `src` birebir aynı):

| # | Bozulan kontrol | Yakalayan test |
|---|---|---|
| M1 | Push'ta tag için `tag.create` aranmıyor | `tags` › kural DEVELOPER'a tag yetkisi vermiyor |
| M2 | Push yayınlanmış release'in tag'ini taşıyabiliyor/silebiliyor | `tags` › HTTPS ile kimse taşıyamaz/silemez |
| M3 | API yayınlanmış release'in tag'ini silebiliyor | `tags` › API `409 tag_in_release` |
| M4 | Release listesinde taslaklar okuyucuya görünüyor | `releases` › taslak gizli |
| M5 | Tekil taslak okuyucuya görünüyor | `releases` › taslak gizli |
| M6 | Yayınlanmış release'in tag'i/hedefi değiştirilebiliyor | `releases` › yayınlanmışta yalnızca başlık, notlar, ön sürüm |
| M7 | "Son sürüm" ön sürümleri de sayıyor | `releases` › son sürüm SemVer'e göre |
| M8 | Ön sürüm bölümü olan sürüm ön sürüm sayılmıyor | `releases` (3 test) |
| M9 | Release notları Markdown kaçışı yapmıyor | `release-notes` › önceki kararlı tag, kaçış |
| M10 | Arşiv boyut sınırı uygulanmıyor | `archive` › `413` |
| M11 | Release yazmaları `release.manage` yerine `repository.push` istiyor (guard ve servis) | `releases` › yalnızca `release.manage` sahipleri |
| M12 | Repo başına arşiv kuyruğu sınırsız | `archive.service.spec` › `503 archive_busy` |
| M13 | Düşük disk eşiği arşiv üretiminde uygulanmıyor | `archive.service.spec` › `503 storage_full` |

13/13 yakalandı. `503` yolları ilk durumda hiç test edilmiyordu (H7 bunları istiyor); rapor hazırlanırken fark edildi ve `archive.service.spec` eklendi.

## 4. Tarayıcı duman testi (P8-09)

`apps/web/scripts/ui-smoke.mjs`, Chrome (headless), production build (`next start`), gerçek nonce CSP. Faz 2–7 adımlarına ek olarak:

1. ADMIN (proje sahibi) Tag'ler sayfasında mesajında XSS yükü olan annotated `v0.1.0` tag'ini oluşturuyor; listede "annotated", mesaj metin olarak.
2. Yeni release formunda `v0.2.0` (ipucu "Yeni tag"), XSS yüklü başlık; "Notları oluştur" `v0.1.0...v0.2.0` karşılaştırmasıyla notu dolduruyor; yayınlanıyor. Ayrıntı sayfasında "Son sürüm", başlık metin olarak, `img`/`script` yok. "Kaynak kod (zip)" bağlantısı `200`, `application/zip`, `PK` imzası, `attachment; filename="<repo>-v0.2.0.zip"`.
3. Repo ana sayfasında son sürüm `v0.2.0`; kod sayfasında "Kodu indir" menüsü (zip, tar.gz). Tag'ler sayfasında `v0.2.0`'ın silme düğmesi kapalı; gerçek `git push <url> :refs/tags/v0.2.0` "the tag of a published release cannot be deleted" ile reddediliyor.
4. DEVELOPER release'leri ve tag'leri görüyor; "Yeni release", yayın/düzenle/sil düğmeleri, tag formu ve tag silme yok.

Sonuç: 26 adımın hepsi geçti, **0 CSP ihlali, 0 beklenmeyen konsol hatası**. `UI_SMOKE_SHOTS` ile tag'ler, yeni release formu ve release sayfasının açık/koyu ekran görüntüleri alındı ve gözle kontrol edildi.

İlk çalıştırma, ekran görüntüsü dizini olmadığı için 8. adımdan sonra durdu (test betiğinin değil, çalıştırmanın hatası); dizin oluşturulup tekrarlandı. İki çalıştırmanın duman testi kullanıcıları ve geçici ADMIN'ler askıya alındı; test API'si (3021) ve web (3020) süreçleri PID ile durduruldu. Geliştirme sunucularına dokunulmadı.

## 5. Docker yığını (P8-09)

`pnpm stack:up` (`docker compose --profile full`, imajlar yeniden derlendi; dev override ile `127.0.0.1:8080` ve `127.0.0.1:2222`), gerçek `git` ve `ssh` istemcisi, iki geçici USER (test sonunda askıya alındı, test reposu çöpe taşındı):

| Kontrol | Sonuç |
|---|---|
| OWNER `**` için gevşek kural ekliyor (DEVELOPER push, force push, silme); DEVELOPER'ın HTTPS tag push'u yine reddedildi ("creating, moving or deleting tags needs the Maintainer role."); API ile tag ve release oluşturma `403` | ✅ |
| OWNER annotated `v1.0.0`'ı gerçek `sshd` ile push etti; release bu tag'e bağlanarak yayınlandı | ✅ |
| Not taslağı: önceki `v1.0.0`, 1 commit; `v1.1.0` `main` üzerinde yayınlandı, son sürüm; SSH ile fetch edilen tag annotated, tagger kullanıcı | ✅ |
| Taslak `v2.0.0-rc.1` (ön sürüm zorunlu, tag yok); DEVELOPER'a `404`, listede yalnızca yayınlanmışlar | ✅ |
| Gerçek `sshd`: `v1.0.0`'ı silme ve taşıma reddedildi ("the tag of a published release cannot be deleted/moved; delete the release first."); HTTPS ile taşıma reddedildi; API `409 tag_in_release`; tag ilk commit'te kaldı | ✅ |
| nginx üzerinden zip (`Content-Length`, `attachment`, `nosniff`, sandbox CSP; `export-ignore` uygulandı) ve tar.gz (tekrar indirmede aynı bayt); DEVELOPER indirebiliyor, anonim `401` | ✅ |
| Release silindi, tag kaldı; ardından SSH ile silinebildi. Taslak yayınlandı: tag yazıldı, ön sürüm son sürüm değil | ✅ |
| Release'ler, release ayrıntısı, yeni release ve tag'ler sayfaları nginx üzerinden nonce CSP ile sunuluyor | ✅ |
| `pnpm stack:down` | ✅ |

İlk çalıştırmada başlık kontrolü `X-Content-Type-Options` değerini birebir `nosniff` bekliyordu; yığında değer `nosniff, nosniff` geliyor: nginx sunucu düzeyindeki güvenlik başlıklarını her yanıta ekliyor, API de kendi `nosniff` ve sandbox CSP'sini koyuyor (`/raw` ile aynı tasarım; iki CSP birlikte uygulanır, sonuç daha sıkı). Kontrol "içerir" olarak düzeltildi, yarım kalan test reposu silindi ve kontrol baştan çalıştırıldı.

## 6. Bilinen sınırlar

1. **Tag'ler için koruma kuralı yok.** Tag yetkisi yalnızca role bağlı (MAINTAINER ve üstü); yalnızca yayınlanmış release'lerin tag'leri kilitli. "Korumalı tag deseni" yok.
2. **Release ekleri (binary asset) yok.** Release'te yalnızca kaynak kod arşivleri indirilebilir; dosya yükleme kapsam dışı.
3. **Release bildirimi ve izleme yok** (ADR-044 §9): yeni sürüm kimseye bildirilmez.
4. **Arşiv önbelleği süreç içi sıralama kullanır.** Repo başına sıralı üretim ve aynı isteklerin paylaşımı tek API sürecinde geçerli; birden çok API kopyası aynı depolamayı paylaşırsa aynı arşiv iki kez üretilebilir (sonuç aynı dosya; tek kurulumda sorun değil).
5. **Silinen repoların arşiv önbelleği hemen silinmez;** saatlik iş en geç iki saat içinde siler. Silinmiş repo `404` verdiği için bu arada sunulmaz.
6. **Release notları taslaktır.** Kaydedilmez; PR'lar merge commit'i veya head'i aralıkta olanlardır (cherry-pick ile taşınan değişiklikler PR olarak eşlenmez). Aralık 1 000 commit'le sınırlı.
7. **"Son sürüm" yalnızca `v` + SemVer release'lerden.** SemVer olmayan tag'ler release olamaz, listede yalnızca tag olarak görünür.
8. **`export-subst` maliyeti** süre ve eşzamanlılık limitiyle sınırlanır; büyük repolarda ilk indirme yavaş olabilir (sonraki bir saat önbellekten).
9. **Tarayıcı duman testi ve Docker yığını doğrulaması CI'da çalışmaz** (Chrome ve çalışan yığın gerekir); elle çalıştırıldı.
10. **Yerel e2e makine yüküne duyarlı.** Rapor hazırlanırken makine yavaşladı (aynı paket öğleden sonra 31 sn, akşam 95 sn; yük ortalaması çalıştırma sırasında 18–28). Tam paket varsayılan paralellikle üç kez çalıştırıldı ve her seferinde farklı dosyalarda yalnızca zaman aşımları görüldü (5 sn test / 10 sn hook; bir test, önceki testin zaman aşımından sonra geç gelen olaylar yüzünden düştü). Gerçek bir doğrulama hatası görülmedi. Aynı zaman aşımlarıyla 4 işçiyle çalıştırmada 34 dosyanın 33'ü geçti; kalan `history` (hazırlıkta 60 commit'i senkron yazıyor) tek başına 12/12 geçti. Hata veren dosyalar (`branch-protection`, `pull-merge`, `pull-reviews`, `repos`, `tags`) yük düşünce tek tek çalıştırıldı, hepsi geçti. Zaman aşımları gevşetilmedi; temiz makinede tam paket CI'da çalışıyor (bkz. §7).

## 7. CI

GitHub Actions `CI` iş akışı her commit'te çalışıyor: lint, typecheck, unit, e2e (PostgreSQL servisi, gerçek `git`), migration drift, build, Docker imajları ve imaj kontrolleri, gerçek `sshd` duman testi, gitleaks.

Faz 8 commit'leri art arda push edildiği için `c9f2f9b` (P8-02) – `6da6658` çalıştırmaları CI'ın eşzamanlılık kuralıyla iptal edildi; içerikleri sonraki çalıştırmalarda test edildi. `4598d7c` (P8-06) yerelde `env.spec` varsayılan değer testi kırık hâlde commit'lenmişti (yeni `GIT_ARCHIVE_*` değişkenleri); `6da6658`'de düzeltildi ve bundan sonra her commit'ten önce typecheck, lint ve unit testleri çalıştıran bir kapı kullanıldı. Tam e2e çalıştırması zamanlanmış işleri doğrulayan testin yeni `archive-cache` işini içermediğini gösterdi; `ecfb64b`'de düzeltildi. `ecfb64b` ve `1ca8a28` çalıştırmaları başarılı (`dd0ccfa` hemen ardından gelen push nedeniyle iptal edildi). Faz 8'in son kod ve doküman commit'i `ef74a76` için çalıştırma 47686140968: **üç iş de başarılı** (lint/typecheck/test/build; Docker imajları ve imaj kontrolleri; gitleaks). CI'da shared 183/183, API unit 381/381, web 228/228, **API e2e 491/491** (34 dosya, temiz makinede varsayılan paralellikle).
