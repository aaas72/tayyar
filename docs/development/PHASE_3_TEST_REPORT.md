# Faz 3 Test Raporu: Authorization

> **Tarih:** 2026-12-03 · **Kapsam:** P3-01 – P3-12 ([plan](PHASE_3_IMPLEMENTATION_PLAN.md), [ADR-038](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-038)) · **Durum:** Ürün sahibi onayı bekliyor. Faz 4'e geçilmedi.

## 1. Özet

Faz 3 kapsamının tamamı uygulandı ve test edildi:
- Proje, repo (yalnızca metadata), proje üyeliği ve repo collaborator tabloları
- Kodda tutulan rol × izin matrisi ve saf `AccessPolicy`
- Tek karar noktası olan `PermissionGuard` (gizli kaynakta `404`, görünür ama yetkisiz kaynakta `403`)
- Yönetici görünürlüğü ve erişim audit'i
- Proje oluşturma ve listeleme
- Üye ve collaborator yönetimi (son aktif `OWNER` koruması dahil)
- Erişilebilir repo listesi
- Kullanıcı arama
- Asgari proje ekranları
- `admin_access_marks` temizliği

| Paket | Test | Sonuç |
|---|---|---|
| `scripts` (yasak API denetleyicisi) | 4 | ✅ 4/4 |
| `packages/shared` | 27 | ✅ 27/27 |
| `apps/api` unit (Faz 3: +109) | 176 | ✅ 176/176 |
| `apps/api` e2e (gerçek PostgreSQL 18, `tayyar_app` rolüyle; Faz 3: +57) | 181 | ✅ 181/181 |
| `apps/web` (Faz 3: +11) | 66 | ✅ 66/66 |
| Tarayıcı duman testi (`apps/web/scripts/ui-smoke.mjs`, Chrome) | 14 adım | ✅ (bkz. §4) |

`pnpm lint` (yasak API kontrolü dahil), `pnpm typecheck`, `pnpm db:drift` ("No difference detected") ve `pnpm build` temiz.

```bash
pnpm db:up && pnpm db:migrate
pnpm lint && pnpm test && pnpm test:e2e && pnpm build
```

## 2. Tamamlanma kriterleri (B1–B13) ve testler

Unit testler `apps/api/src/modules/rbac/`, e2e testler `apps/api/test/` altındadır. `access` = `access.e2e-spec.ts`.

| # | Kriter | Testler | Sonuç |
|---|---|---|---|
| B1 | Rol × izin matrisi | `rbac.spec.ts` › *permission matrix (B1)*: SECURITY §4.2 tablosu testte hücre hücre yazılı. 18 izin × 4 rol = 72 hücrenin her biri hem `roleHas` hem tam `resolveAccess` ile karşılaştırılır. İzin listesinin belgeyle birebir aynı olduğu ayrıca test edilir. | ✅ |
| B2 | Etkin rol | `rbac.spec.ts` › *effective role (B2)*: kişisel sahip = `OWNER`, proje ve collaborator rolünün en yükseği alınır, proje rolü kişisel repoya sızmaz. `access` › *a collaborator role never lowers a project role* | ✅ |
| B3 | Gizli kaynak | `access` › *a stranger gets 404 on every project route…* (5 rota; yanıt, var olmayan projeninkiyle aynı), *a stranger gets 404 for a personal repository and its collaborators*, *malformed paths are simply not found*; listelerde görünmez | ✅ |
| B4 | IDOR | `access` › *IDOR: a MAINTAINER of one project cannot reach another…* (başka projenin üyesi `404 not_a_member`), *self-escalation* (override ile kendini ekleme `403`); unit: *nobody adds themselves* | ✅ |
| B5 | Ekleme/çıkarma | `access` › *an added member gets access at once and loses it at once when removed* (proje + proje reposu + listeler), *soft-deleted projects and repositories disappear* | ✅ |
| B6 | Yönetici | `access` › *ADMIN and AUDITOR read every project and repository; access is audited once per day*: kimlik bilgisi + repo + gün başına tek kayıt; yeni gün ve yeni oturum yeni kayıt oluşturur; sahibin kendi erişimi kayda geçmez. *AUDITOR never manages (403); ADMIN needs a reason (400)…*: `reason_required`, kısa gerekçe `400`, `adminOverride=true` ve gerekçe metadata'da, gereksiz gerekçe `400 reason_not_applicable`. *an ADMIN has no push or settings permission…*. Unit: *ADMIN and AUDITOR read everything*, *only ADMIN may manage without membership, and only with a reason* | ✅ |
| B7 | Proje oluşturma | `access` › *ADMIN and PROJECT_MANAGER create a project…* (namespace, ilk `OWNER`, audit aynı transaction'da), *USER and AUDITOR cannot create projects (403)*, *another active user may be named as the first OWNER*, *refuses unknown or inactive owners and leaves nothing behind*, *slugs share the URL space with usernames and reserved names* (`409 slug_taken`, 7 geçersiz slug `400`) | ✅ |
| B8 | Üyelik kuralları | `access` › *MAINTAINER manages only DEVELOPER and REPORTER*, *DEVELOPER and REPORTER manage nobody (403) but may leave*, *OWNER grants OWNER; the last active OWNER cannot be removed or demoted* (askıdaki ikinci `OWNER` sayılmaz), *two OWNERs removing each other at the same time leave exactly one* (5 tur, eşzamanlı), *only active users are added…*; unit: *membership change rules (B8)* | ✅ |
| B9 | Collaborator kuralları | `access` › *the owner of a personal repository manages its collaborators* (ekle, rol, kendi çıkışı, audit), *the owner cannot be a collaborator; OWNER is not a collaborator role*, *an archived repository is readable but refuses write permissions* | ✅ |
| B10 | Tek karar noktası | `route-coverage.spec.ts`: `ProjectsController` ve `RepositoriesController`'daki 13 rotanın her biri `@RequirePermission` veya açık `@NoResourcePermission` taşır, ikisini birden taşımaz. `membership.service.spec.ts`: servis, guard olmadan çağrılsa da veritabanına dokunmadan `403`/`404` döner | ✅ |
| B11 | Audit | `access`: `project.created`, `member.added`, `member.role_changed`, `member.removed`, `collaborator.added`, `collaborator.role_changed`, `collaborator.removed`, `admin.repository.accessed`; her biri iş transaction'ı içinde `AuditService.record(tx, …)` ile yazılır (`namespace_id`, `repository_id` dolu) | ✅ |
| B12 | PAT | `access` › *read routes accept api:read; membership changes refuse any PAT*: `api:write` kapsamlı PAT bile üyelik ve proje oluşturma uçlarında `401 pat_not_allowed` alır, 7 okuma ucu `200` döner | ✅ |
| B13 | Mevcut testler | Faz 1–2 testlerinin tamamı geçiyor (yukarıdaki tablo); CI yeşil (§5) | ✅ |

Ek olarak:
- `schema-phase3.e2e-spec.ts` (31 test): CHECK, FK ve benzersizlik kurallarını doğrudan veritabanında dener.
- `scheduler.e2e-spec.ts` › *deletes admin access marks older than 2 days*.
- `access` › *user directory (P3-10)*: yalnızca aktif kullanıcılar döner, e-posta dönmez, boş sorgu `400`, oturumsuz istek `401`.

## 3. Mutasyon kontrolleri

Testlerin gerçekten koruduğunu görmek için kodu bilerek bozup testleri çalıştırdım. Her bozulma geri alındı.

| Bozulma | Yakalayan test |
|---|---|
| `member.manage` en düşük rolü `DEVELOPER` | B1 matris |
| Arşivli repoda yazma engeli kaldırıldı | *archived repositories* |
| `ADMIN` override kümesine `repository.push` eklendi | B6 unit |
| Üye çıkarmada `OWNER` satır kilidi (`FOR UPDATE`) kaldırıldı | *two OWNERs removing each other at the same time* |
| Son `OWNER` sayımında askıdaki kullanıcı da sayıldı | *the last active OWNER cannot be removed* |
| Aktif olmayan kullanıcı eklenebilir | *only active users are added* |
| `reason_not_applicable` kontrolü kaldırıldı | B6 e2e |
| Yönetici erişim audit'inde tekrar engeli kaldırıldı | B6 e2e (3 yerine 4+ kayıt) |
| Proje listesinde üyelik filtresi kaldırıldı | B3 |
| Repo listesinde görünürlük filtresi kaldırıldı | B3 |
| Override ile kendini yükseltme serbest | B4 |
| Serviste ikinci yetki kontrolü kaldırıldı | `membership.service.spec.ts` (e2e bunu göremez, çünkü guard önce durdurur) |

Bir bozulma yakalanmadı ve bu beklenen bir durum: resolver'daki `deletedAt` kontrolünü kaldırmak hiçbir testi düşürmedi. Bu kontrole zaten ulaşılamıyor: `repositories_active_slug` CHECK kuralı silinen repoda `active_slug` alanını `NULL` olmaya zorluyor ve aktif slug ile yapılan arama silinen repoyu hiç bulmuyor. Kontrol yine de ikinci bir savunma olarak kodda kaldı.

## 4. Tarayıcı duman testi (P3-11)

Testi `next start` (production build), yerel API ve Chrome headless üzerinde, gerçek CSP altında çalıştırdım:

```bash
node apps/web/scripts/ui-smoke.mjs http://127.0.0.1:3000 <admin> <parola>
```

14 adımın tamamı geçti. Faz 3 adımları şunlar:
- `ADMIN` `/projects/new` ile proje oluşturur ve `OWNER` olarak proje sayfasına gider.
- Yeni kullanıcıyı `DEVELOPER` olarak ekler; üye satırı görünür.
- Yeni kullanıcı `/projects` sayfasında projeyi kendi rolüyle görür, "Yeni proje" bağlantısını görmez.
- Aynı kullanıcı proje sayfasında üye ekleme ve çıkarma kontrollerini görmez.
- Var olmayan bir proje nötr "bulunamadı ya da erişim yetkiniz yok" mesajını gösterir.

CSP ihlali ve beklenmeyen konsol hatası çıkmadı (0). Test için oluşturulan geçici `ADMIN` hesabı test sonrasında askıya alındı ve oturumları kapatıldı.

## 5. CI

GitHub Actions `CI` iş akışı bu fazın her commit'inde çalıştı: lint, unit, e2e (PostgreSQL servisiyle), build, gitleaks.
- P3-03 ve P3-04…P3-10 commit'leri yeşil.
- P3-02'nin koşusu sonraki push tarafından iptal edildi (`cancelled`), bir hata nedeniyle değil. Aynı kod sonraki koşularda geçti.
- Faz 3'ün son kod commit'i `1014ea1` (P3-11) CI'da yeşil: lint, unit, e2e, build ve gitleaks geçti.

## 6. Bilinen sınırlamalar ve sonraki fazlara kalanlar

- **Repolar yalnızca metadata:** Repo oluşturma API'si ve ekranı, diskte repo, dosya tarayıcısı, sahiplik devri, arşivleme, silme ve proje ayarları Faz 4'te ([ADR-038 §1](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-038)). Faz 3 testleri repoları veritabanı fixture'ı olarak oluşturur.
- **Collaborator ekranı:** API hazır ve test edildi. Web ekranı repo sayfalarıyla birlikte Faz 4'te gelecek (ADR-038 §7).
- **`pull_request.merge` ve `branch.protected.push`:** Matristeki taban roller uygulandı. Korumalı dal kuralının bu izinleri daraltması Faz 5/7'de.
- **Üye olan `ADMIN`:** Bir projede örneğin `MAINTAINER` olan `ADMIN`, o projede rolüyle hareket eder. Override yalnızca hiç üye olmadığı kaynakta kullanılabilir. Rolünün izin vermediği bir işlem (örneğin `OWNER` vermek) için önce üyelikten ayrılması gerekir. Bu, ADR-026'daki "override istisnadır" ilkesiyle tutarlı.
- **Yönetici erişim audit'i:** Kayıt yalnızca repo erişiminde yazılıyor (SECURITY §4.1). Proje sayfası ve listeler kayda geçmiyor. Bir repoyu açmak, `ADMIN`/`AUDITOR` için ilgili gün ve kimlik bilgisi başına bir kayıt oluşturur.
- **Kullanıcı arama:** Oturum açmış her kullanıcı, aktif kullanıcıların kullanıcı adı ve görünen adını arayabilir (en fazla 20 sonuç). E-posta, rol ve durum dönmez (plan P3-10).
- **Biçimlendirme:** `apps/api` içinde `prettier` kurulu ama CI'da zorunlu değil ve mevcut dosyalar da biçimlendirilmemiş. Faz 3 bunu değiştirmedi.
