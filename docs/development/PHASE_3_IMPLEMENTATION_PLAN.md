# Faz 3: Authorization Uygulama Planı

> **Durum:** Onaylandı, uygulanıyor · **Tarih:** 2026-12-03 · **Onay:** ürün sahibi (Faz 2 onayı ve Faz 3 kararları 1–4)
> İlgili: [SECURITY_ARCHITECTURE §4](../architecture/SECURITY_ARCHITECTURE.md#4-yetkilendirme-rbac) · [DATABASE_DESIGN §2.2, §6b](../architecture/DATABASE_DESIGN.md#6b-faz-3-migration-tasarımı) · [SYSTEM_ARCHITECTURE §5](../architecture/SYSTEM_ARCHITECTURE.md#5-backend-modül-mimarisi) · [DEVELOPMENT_ROADMAP](DEVELOPMENT_ROADMAP.md#faz-3-authorization) · [PROJECT_STATUS](../PROJECT_STATUS.md)

Faz 3; proje ve repository rolleri, izin matrisi, tek noktadan yetki kararı (`AccessPolicy`), yöneticilerin tüm repoları görmesi ve bunun audit'e yazılması ile üyelik yönetimini sağlar. Diskte repo oluşturma ve gözatma Faz 4'tedir.

## 1. Kesin kararlar (ürün sahibi, 2026-12-03)

| # | Karar | Kayıt |
|---|---|---|
| 1 | Kapsam: tablolar (`projects`, `repositories` metadata, üyelikler) + yetki + üyelik API'leri; diskte repo Faz 4 | [ADR-038](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-038) |
| 2 | İlk `OWNER` oluşturan kişidir; `ADMIN`/`PROJECT_MANAGER` başka bir aktif kullanıcıyı seçebilir | ADR-038 |
| 3 | Birden çok `OWNER`; son aktif `OWNER` korunur; `MAINTAINER` yalnızca kendinden düşük rolleri yönetir | ADR-038 |
| 4 | Faz 3'te asgari proje ekranları (liste, oluşturma, üyeler) | ADR-038 |
| – | Roller ve izinler kodda sabit (önceden Proposed, Faz 3 ile kabul) | [ADR-016](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-016) |

## 2. Yetki modeli (uygulama)

- **İzinler** SECURITY §4.2 matrisindeki adlarla kodda tanımlanır, ek olarak `project.read` (her proje rolü). Matris `@tayyar/shared`'da değil, API'de (`RbacModule`) yaşar; web yalnızca API'nin döndürdüğü `permissions` listesini gösterir.
- **Etkin rol** = max(kişisel namespace sahipliği → `OWNER`, proje rolü, collaborator rolü). Hiçbiri yoksa erişim yoktur.
- **Sistem rolleri:** `ADMIN` ve `AUDITOR` her proje ve repoda okuma izinlerine (`project.read`, `repository.read`) sahiptir. `ADMIN` üyesi olmadığı kaynakta yalnızca yönetim izinlerini (`member.manage`, Faz 4'te devir/arşiv/silme) **gerekçeyle** kullanır; push, merge ve ayar izinleri yoktur. `AUDITOR` yönetim yapamaz.
- **Arşivli repo:** okuma ve üyelik yönetimi serbest, yazma izinleri (`repository.push` vb.) reddedilir.
- **Gizli kaynak → `404`, görünür ama yetkisiz → `403`.** Bir kullanıcı repoyu/projeyi göremiyorsa varlığı da sızdırılmaz.
- **Tek karar noktası:** `AccessPolicy.can(actor, permission, ctx)` saf bir fonksiyondur. `PermissionGuard` (`@RequirePermission`) controller seviyesinde, servisler ikinci kez (derinlemesine savunma) aynı fonksiyonu çağırır. `RbacModule` `repositories` tablosunu okumaz; `ResourceContext`'i `RepositoryResolver` / `ProjectResolver` üretir (SYSTEM §5.3/5).
- **Yönetici erişim audit'i:** yöneticinin üyesi olmadığı repoya erişimi `admin.repository.accessed` olarak oturum (veya PAT) + repo + gün başına bir kez yazılır (`admin_access_marks`). Gerekçeli yönetim eylemleri `admin.override` olarak, `adminOverride = true` ile yazılır.
- **PAT:** Okuma uçları `api:read` PAT kabul eder. Üyelik değiştiren uçlar Faz 3'te yalnızca session ile çalışır.

## 3. API yüzeyi (`/api/v1`)

| Uç | İzin | Açıklama |
|---|---|---|
| `GET /projects` | oturum | Üyesi olunan projeler; `ADMIN`/`AUDITOR` için tümü |
| `POST /projects` | `ADMIN`, `PROJECT_MANAGER` | `{ slug, name, description?, ownerUsername? }` (ilk `OWNER` kullanıcı adıyla seçilir; arama ekranı kullanıcı adı döner) → proje + namespace + ilk `OWNER` |
| `GET /projects/:slug` | `project.read` | Proje + çağıranın rolü ve izinleri |
| `GET /projects/:slug/members` | `project.read` | Üyeler (kullanıcı adı, görünen ad, rol, durum) |
| `POST /projects/:slug/members` | `member.manage` | `{ username, role, reason? }` |
| `POST /projects/:slug/members/:userId/role` | `member.manage` | `{ role, reason? }`; son `OWNER` koruması |
| `DELETE /projects/:slug/members/:userId` | `member.manage` veya kendisi | `{ reason? }`; son `OWNER` koruması |
| `GET /repos` | oturum | Erişilebilir repolar (sahip, collaborator, proje üyesi; `ADMIN`/`AUDITOR` için tümü) |
| `GET /repos/:namespace/:repo` | `repository.read` | Metadata + çağıranın rolü ve izinleri; yönetici erişim audit'i |
| `GET /repos/:namespace/:repo/collaborators` | `repository.read` | Collaborator listesi |
| `POST /repos/:namespace/:repo/collaborators` | `member.manage` | `{ username, role, reason? }`; sahip collaborator olamaz |
| `POST /repos/:namespace/:repo/collaborators/:userId/role` | `member.manage` | `{ role, reason? }` |
| `DELETE /repos/:namespace/:repo/collaborators/:userId` | `member.manage` veya kendisi | `{ reason? }` |
| `GET /users?q=` | oturum | Üye eklemek için aktif kullanıcı arama (yalnızca kullanıcı adı ve görünen ad) |

`reason` yalnızca `ADMIN`'in üyesi olmadığı kaynakta yaptığı yönetim eyleminde zorunludur. Diğer durumlarda gönderilmesi `400`'dür (yanlışlıkla override izlenimi verilmez).

Audit eylemleri (SECURITY §8): `project.created`, `member.added`, `member.role_changed`, `member.removed`, `collaborator.added`, `collaborator.role_changed`, `collaborator.removed`, `admin.repository.accessed`, `admin.override`.

## 4. İş kalemleri

| ID | İş | Test |
|---|---|---|
| P3-01 | Kararların ADR ve dokümanlara işlenmesi, bu plan, `PROJECT_STATUS.md` | Link kontrolü |
| P3-02 | Prisma şeması + `phase3_authorization` migration'ı (DATABASE §6b), drift kontrolü | e2e: CHECK'ler, `active_slug` tekilliği, namespace XOR, `tayyar_app` yetkileri |
| P3-03 | İzinler, rol sıralaması, matris, `AccessPolicy` (saf) | Unit: her rol × her izin, etkin rol, sistem rolleri, arşiv |
| P3-04 | `MembershipService`, `ProjectResolver`, `RepositoryResolver`, `PermissionGuard`, `@RequirePermission`, 404/403 ayrımı | Unit + e2e; tüm `projects`/`repos` rotalarında izin işaretinin varlığını denetleyen test |
| P3-05 | Yönetici görünürlüğü: `admin_access_marks`, `admin.repository.accessed`, gerekçeli `admin.override` | e2e |
| P3-06 | Proje oluşturma, listeleme, okuma | e2e |
| P3-07 | Proje üyeleri API'si (ekleme, rol, çıkarma, son `OWNER`, eşzamanlılık) | e2e |
| P3-08 | Repo metadata okuma ve erişilebilir repo listesi (fixture repolar) | e2e |
| P3-09 | Repo collaborator API'si | e2e |
| P3-10 | Kullanıcı arama (`GET /users`) | e2e |
| P3-11 | Web: proje listesi, proje oluşturma, proje üyeleri | Bileşen testleri + tarayıcı duman testi |
| P3-12 | Temizlik işine `admin_access_marks`, `PROJECT_STATUS.md`, Faz 3 test raporu | – |

Yeni bağımlılık beklenmiyor.

## 5. Tamamlanma kriterleri ve test eşlemesi

| # | Kriter | Beklenen |
|---|---|---|
| B1 | Rol × izin matrisi | Her rol × her izin, SECURITY §4.2'den kopyalanmış beklenen tabloyla unit testte karşılaştırılır |
| B2 | Etkin rol | Sahiplik / proje / collaborator rolünün en yükseği; hiçbiri yoksa erişim yok; collaborator rolü proje rolünü düşürmez |
| B3 | Gizli kaynak | Üye olmayan kullanıcı başkasının kişisel reposunu ve üyesi olmadığı projeyi listede göremez, URL'de `404` alır (üyeler ve collaborator uçları dahil) |
| B4 | IDOR | Başka projenin/reponun üye kimliğiyle işlem `404`; P1'in `MAINTAINER`'ı P2'yi yönetemez; yol ile kimlik uyuşmazlığı reddedilir; kendini ekleyemez |
| B5 | Ekleme/çıkarma | Eklenen kullanıcı hemen erişir, çıkarılan hemen erişemez |
| B6 | Yönetici | `ADMIN` ve `AUDITOR` tüm projeleri ve repoları okur; erişim gün/oturum/repo başına bir kez audit'e düşer; `AUDITOR` yönetemez (`403`); `ADMIN` gerekçesiz yönetemez (`400`), gerekçeyle yönetir (`admin.override`); `ADMIN`'in push/ayar izni yoktur |
| B7 | Proje oluşturma | Yalnızca `ADMIN`/`PROJECT_MANAGER`; slug kullanıcı adı/proje/rezerve adla çakışırsa `409`/`400`; namespace aynı transaction'da; ilk `OWNER` oluşturan veya seçilen aktif kullanıcı |
| B8 | Üyelik kuralları | `MAINTAINER` yalnızca `DEVELOPER`/`REPORTER` verir ve yönetir; `OWNER` `OWNER` verebilir; son aktif `OWNER` çıkarılamaz/düşürülemez (eşzamanlı istekler dahil); yalnızca aktif kullanıcı eklenir |
| B9 | Collaborator kuralları | Kişisel repoda sahip yönetir; sahip collaborator olamaz; roller en fazla `MAINTAINER` |
| B10 | Tek karar noktası | `projects`/`repos` controller'larındaki her rota `@RequirePermission` veya açık bir işaret taşır (test); servisler aynı `AccessPolicy`'yi çağırır |
| B11 | Audit | Her üyelik değişikliği ve proje oluşturma aynı transaction'da audit'e yazılır |
| B12 | PAT | Okuma uçları `api:read` ile çalışır, üyelik değiştiren uçlar PAT'i reddeder |
| B13 | Mevcut testler | Faz 1–2 testlerinin tamamı geçer, CI yeşil |
