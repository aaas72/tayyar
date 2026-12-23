# Sistem Mimarisi

> **Durum:** Taslak v2 (mimari denetim sonrası, [ARCHITECTURE_REVIEW](ARCHITECTURE_REVIEW.md)) · **Tarih:** 2026-12-03 · **Sahip:** Technical Lead
> İlgili: [DATABASE_DESIGN](DATABASE_DESIGN.md) · [SECURITY_ARCHITECTURE](SECURITY_ARCHITECTURE.md) · [GIT_ENGINE_DESIGN](GIT_ENGINE_DESIGN.md) · [ADR](../decisions/ARCHITECTURE_DECISION_RECORDS.md)

Bu doküman Tayyar'ın (şirket içi Git platformu) üst seviye mimarisini tanımlar. Yeni bir geliştirmeye başlamadan önce okunmalıdır. Bu dokümana aykırı bir değişiklik ADR ile kayda geçirilmeden yapılmaz.

---

## 1. Amaç ve kapsam

- Tek bir şirkete hizmet veren, tamamen şirket kontrolünde çalışan, GitHub benzeri bir Git platformu.
- Git motoru **yazılmaz**. Repository'ler sunucuda **bare repository** olarak tutulur ve tüm Git işlemleri **native Git CLI** ile yapılır ([ADR-003](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-003)).
- **Multi-tenant değildir.** Tek organizasyon, tek veritabanı, tek Git storage.
- Erişim: şirket ağı/VPN ve güvenli internet erişimi (HTTPS + SSH).

### Kapsam dışı (şimdilik)
Git LFS, wiki, fork akışı, harici IdP (LDAP/SSO) ve çoklu sunucu (HA) kurulumu. Bunlardan herhangi biri gerektiğinde ayrı bir ADR ile eklenir. (Issue tracker Faz 11'de kapsama alındı: [ADR-058](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-058). Dahili CI Faz 12'de kapsama alındı: [ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060); webhook'lar ertelendi: [ADR-059](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-059).)

## 2. Mimari ilkeler

1. **Modular Monolith.** Tek bir NestJS süreci, sınırları net modüller. Mikroservis yok ([ADR-002](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-002)).
2. **Yetki her zaman backend'de doğrulanır.** Frontend yalnızca gösterir, karar vermez.
3. **Varsayılan kapalı (deny by default).** Repository'ler private'tır; açık bir izin yoksa erişim yoktur.
4. **Git'e asla shell üzerinden gidilmez.** Yalnızca `spawn(binary, args[])`, izinli alt komutlar ve doğrulanmış girdiler kullanılır ([GIT_ENGINE_DESIGN §4](GIT_ENGINE_DESIGN.md#4-gitrunner-güvenli-komut-çalıştırma)).
5. **Her modül kendi verisinin sahibidir.** Başka bir modülün tablosuna doğrudan Prisma sorgusu atılmaz; o modülün public servisi kullanılır.
6. **Gözlemlenebilirlik ve denetim.** Güvenlik açısından anlamlı her eylem Audit Log'a yazılır.
7. **Basitlik.** Redis, kuyruk ve ek servisler ancak ölçülmüş bir ihtiyaç olduğunda eklenir ([ADR-019](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-019)).

## 3. Bağlam diyagramı (C4 – Seviye 1)

```mermaid
flowchart LR
    dev["Geliştirici<br/>(tarayıcı + git istemcisi)"]
    admin["Platform Yöneticisi"]
    sys["Tayyar Platformu"]
    smtp["Şirket SMTP sunucusu<br/>(bildirimler, opsiyonel)"]
    backup["Bağımsız yedek deposu<br/>(şifreli, off-site)"]

    dev -- "HTTPS (web, API, git smart HTTP)" --> sys
    dev -- "SSH (git)" --> sys
    admin -- "HTTPS (admin paneli)" --> sys
    sys -- "SMTP/TLS" --> smtp
    sys -- "şifreli yedek" --> backup
```

## 4. Container diyagramı (C4 – Seviye 2)

```mermaid
flowchart TB
    user(["Kullanıcı"])

    subgraph edge["Docker network: edge (port yayını yapanlar)"]
        nginx["Nginx<br/>TLS sonlandırma, yönlendirme,<br/>istek boyutu ve rate limit"]
        sshgw["git-ssh<br/>OpenSSH + forced command<br/>(Faz 5)"]
    end

    subgraph app["Docker network: app (internal)"]
        web["web<br/>Next.js (SSR + UI)"]
        api["api<br/>NestJS modular monolith<br/>:3001 public API<br/>:3101 iç API"]
    end

    subgraph gitnet["Docker network: gitint (internal)"]
        gitint["yalnızca api:3101 ve git-ssh"]
    end

    subgraph data["Docker network: data (internal)"]
        pg[("PostgreSQL")]
        redis[("Redis<br/>(gerektiğinde)")]
    end

    gitvol[("git-data volume<br/>bare repositories")]

    user -- "443 HTTPS" --> nginx
    user -- "SSH (host 2222)" --> sshgw
    nginx -- "/ (UI)" --> web
    nginx -- "/api/* ve Smart HTTP (/git/*'e eşlenir) → :3001" --> api
    web -- "sunucu tarafı fetch → :3001<br/>(cookie ve X-Forwarded-For)" --> api
    sshgw -- "iç API :3101: key sorgusu, yetki" --> gitint
    gitint --> api
    sshgw -- "git-upload-pack / git-receive-pack" --> gitvol
    api -- "Prisma (tayyar_app rolü)" --> pg
    api -. "opsiyonel" .-> redis
    api -- "native git CLI" --> gitvol
```

| Container | Teknoloji | Sorumluluk | Dışarı açık mı? |
|---|---|---|---|
| `nginx` | Nginx | TLS, HTTP→HTTPS, path yönlendirme, `client_max_body_size`, temel rate limit, güvenlik header'ları | **Evet** (443, 80→443) |
| `git-ssh` | OpenSSH + küçük wrapper (`apps/git-ssh`), `api` ile **aynı base image ve Git sürümü** | SSH Git erişimi; shell yok, yalnızca forced command | **Evet** (port Q7: 22 veya 2222) |
| `web` | Next.js | Arayüz, SSR. İş kuralı içermez | Hayır (yalnızca Nginx üzerinden) |
| `api` | NestJS | Tüm iş kuralları, yetki, Git işlemleri, Smart HTTP. **İki listener:** `:3001` public API (Nginx ve web'den), `:3101` iç API (yalnızca `gitint` ağı ve container içi hook'lar) | Hayır |
| `postgres` | PostgreSQL 18 (data checksums açık) | Kalıcı ilişkisel veri | Hayır. Geliştirmede yalnızca dev override ile `127.0.0.1:5440`. |
| `redis` | Redis | Dağıtık rate limit, cache, kuyruk (**gerektiğinde**) | Hayır |
| `runner` (Faz 12) | Node (`apps/runner`), Docker Engine API | CI işlerini kullan-at konteynerlerde çalıştırır. İş mantığı yok: işi iç API'den (`:3101`, `gitint` ağı) token ile kiralar, kaynak kodu `git archive` olarak alır, log ve sonucu geri yollar. **Docker soketi yalnızca bu container'dadır**; `api`'de Docker yoktur ([ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060) §4–6) | Hayır |
| CI iş konteynerleri | Kullanıcının seçtiği izinli imaj | `.tayyar/ci.yml` adımları; root olmayan kullanıcı, yetkisiz, kaynak sınırlı; yalnızca `ci-jobs` ağı (internet var, platform ağları ve özel ağlar güvenlik duvarıyla kapalı) | Hayır |
| `git-data` | Docker volume / host dizini (üretimde snapshot destekli FS) | Bare repository'ler | Yalnızca `api` ve `git-ssh` mount eder (aynı UID) |

**Ağ izolasyonu:**
- `app`, `gitint` ve `data` ağları `internal: true`'dur, dışarıya çıkışları yoktur.
- `postgres`'e yalnızca `api` erişebilir. `web` veritabanına ve iç API'ye erişemez.
- İç API (`:3101`), public API'den **port ve ağ seviyesinde** ayrıdır. Yalnızca Nginx'te path engellemeye güvenilmez ([ADR-027](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-027)).
- **Port yayını:** Docker, yalnızca `internal` ağlara bağlı bir container'ın portunu **host'a yayınlamaz** (2026-12-03'te test edildi). Bu yüzden:
  - Ana `docker-compose.yml` üretime benzer, izole yapıyı tanımlar.
  - Geliştirmeye özel `docker-compose.dev.yml` override'ı, Postgres'i ayrıca internal olmayan `devhost` ağına bağlar ve `127.0.0.1:5440` portunu yayınlar ([ADR-029](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-029)).
- Ayrıntılar: [SECURITY_ARCHITECTURE §9](SECURITY_ARCHITECTURE.md#9-altyapı-ve-ağ-izolasyonu).

## 5. Backend modül mimarisi

### 5.1 Modül haritası ve bağımlılık yönü

Bağımlılıklar **yalnızca aşağı doğru** akar. Döngüsel bağımlılık yasaktır (`forwardRef` kullanılmaz). Yatay iletişim gerekiyorsa domain event kullanılır (§5.3).

```mermaid
flowchart TB
    subgraph L4["Katman 4: Etkileşim"]
        PR["PullRequestModule"]
        CR["CodeReviewModule"]
        REL["ReleaseModule"]
        ISS["IssueModule"]
        CI["CiModule<br/>(çalıştırmalar, runner iç API, secret'lar)"]
    end
    subgraph L3["Katman 3: Repository domain"]
        REPO["RepositoryModule"]
        BR["BranchModule"]
        CM["CommitModule"]
    end
    subgraph L2["Katman 2: Organizasyon ve erişim"]
        PRJ["ProjectModule"]
        RBAC["RbacModule"]
        AUTH["AuthModule"]
        USR["UserModule"]
        NS["NamespaceModule"]
    end
    subgraph L1["Katman 1: Altyapı / çekirdek"]
        GIT["GitModule<br/>(native git CLI)"]
        AUD["AuditLogModule"]
        NTF["NotificationModule"]
        CORE["Core: Config, Prisma,<br/>Health, Events"]
    end

    PR --> CR
    PR --> BR
    PR --> CM
    CR --> CM
    REL --> BR
    REL --> CM
    ISS --> IL["IssueLinks<br/>(PR merge → issue kapanışı)"]
    PR --> IL
    GT --> IL
    PR --> CT["CiTrigger<br/>(push/PR → çalıştırma)"]
    GT --> CT
    CI --> CT
    CT --> GIT
    BR --> REPO
    CM --> REPO
    GT["GitTransportModule<br/>(Smart HTTP, iç API, hook'lar)"] --> REPO
    GT --> BR
    GT --> GIT
    BR --> GIT
    CM --> GIT
    REPO --> GIT
    REPO --> PRJ
    REPO --> RBAC
    PRJ --> RBAC
    RBAC --> USR
    RBAC --> NS
    USR --> NS
    PRJ --> NS
    REPO --> NS
    AUTH --> USR
    L4 --> RBAC
    L3 --> RBAC
    L2 --> AUD
    L3 --> AUD
    L4 --> AUD
    GIT --> CORE
    AUD --> CORE
    NTF --> CORE
```

> Audit için `AuditService.record()` iş transaction'ı içinde çağrılır. Bildirimler de Faz 6'dan itibaren event ile değil, iş transaction'ı içinde `NotificationWriter` ile yazılır ([ADR-042](../decisions/ARCHITECTURE_DECISION_RECORDS.md) §11; event altyapısı ADR-018 Proposed kalır). `NotificationWriter` başka modüle bağımlı olmayan ayrı bir modüldedir; böylece `RefUpdates`, merge ve PR servisleri döngüsüz kullanır.

### 5.2 Modül sorumlulukları

| Modül | Sorumluluk | Sahip olduğu tablolar | Bağımlı olduğu modüller | Dışa sunduğu (public API) | Faz |
|---|---|---|---|---|---|
| **Core** (`config`, `prisma`, `health`, `events`, `scheduler`) | Ortam değişkeni doğrulama, Prisma bağlantısı, liveness/readiness, domain event altyapısı, zamanlanmış işler (tek çalıştırıcı garantili, [ADR-030](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-030)) | – | – | `PrismaService`, `ConfigService`, `EventBus`, `JobScheduler` | 1 (config, prisma, health), 2 (scheduler) |
| **AuthModule** | Login/logout, session, MFA/TOTP, parola değiştirme, parola sıfırlama (Faz 2'de yönetici başlatır, e-posta ile self-servis SMTP gelince: [ADR-031](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-031)), PAT ve SSH key ile kimlik doğrulama, CSRF, güvenilir proxy / istemci IP çözümleme | `sessions`, `mfa_factors`, `recovery_codes`, `personal_access_tokens`, `password_reset_tokens` | User, Audit | `AuthGuard`, `CurrentUser` decorator, `TokenAuthService` (Git HTTP için) | 2 |
| **UserModule** | Kullanıcı yaşam döngüsü, profil, durum (aktif/askıda), sistem rolü (`ADMIN`/`AUDITOR`/`PROJECT_MANAGER`/`USER`), SSH key yönetimi. Kullanıcı oluşturulurken kişisel namespace'i de oluşturur. | `users`, `ssh_keys` | Namespace, Audit | `UserService`, `SshKeyService` | 2 (SSH key: 5) |
| **NamespaceModule** | URL'deki ilk bölümün (kullanıcı adı / proje slug) tekilliği, rezerve adlar, namespace çözümleme | `namespaces` | Core | `NamespaceService` | 2 |
| **RbacModule** | Rol ve izin modeli, üyelik tablolarının **tek sahibi**, yönetici görünürlüğü, `can(user, action, resourceContext)` kararı. Repository tablosunu okumaz: kaynak bilgisi çağıran tarafından `ResourceContext` olarak verilir (§5.3/5). | `project_members`, `repository_members` | User, Namespace | `PermissionGuard`, `@RequirePermission()`, `AccessPolicy`, `MembershipService` | 3 |
| **ProjectModule** | Ekip projeleri (namespace türü), proje ayarları. Üye ekleme/çıkarma Rbac'ın `MembershipService`'i üzerinden yapılır. | `projects` | Namespace, Rbac, Audit | `ProjectService` | 3 (oluşturma, listeleme, üyeler), 4 (ayarlar, silme) |
| **RepositoryModule** | Repository metadata, kişisel ve proje reposu oluşturma, silme/arşivleme, sahiplik devri, collaborator yönetimi, varsayılan branch, dosya tarayıcısı ve README. Tüm repolar private'tır. | `repositories` | Namespace, Project, Rbac, Git, Audit | `RepositoryService`, `RepositoryResolver` | 3 (metadata okuma, resolver, collaborator'lar; [ADR-038](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-038)), 4 (oluşturma, tarayıcı, devir, arşiv, silme) |
| **GitModule** | Native Git CLI'nin tek giriş noktası: güvenli çalıştırma, storage yolu, okuma/yazma primitifleri. **Saf altyapıdır**, yetki bilmez. | – (dosya sistemi) | Core | `GitRunner`, `GitReader`, `GitWriter`, `RepoStorage` | 4 (okuma), 5 (yazma) |
| **GitTransportModule** | Smart HTTP endpoint'leri (`:3001`, `/git/*`), iç API (`:3101`): SSH key sorgusu, SSH yetkilendirme, pre/post-receive hook uçları | – | Git, Repository, Rbac, Branch, Auth, Audit | – (yalnızca controller'lar) | 5 |
| **BranchModule** | Branch listeleme/oluşturma/silme, protected branch kuralları, push politikası değerlendirme | `protected_branches` | Repository, Git, Rbac | `BranchService`, `BranchProtectionService` | 5, 7 |
| **CommitModule** | Commit geçmişi, commit detayı, diff, karşılaştırma | – | Repository, Git | `CommitService`, `DiffService` | 5 |
| **PullRequestModule** | PR yaşam döngüsü, numaralandırma, reviewer atama, merge (merge/squash) | `pull_requests`, `pull_request_reviewers`, `pr_comments` | Branch, Commit, CodeReview, Rbac | `PullRequestService` | 6 |
| **CodeReviewModule** | Review'lar (approve / request changes), satır bazlı yorumlar, merge uygunluk kontrolü | `reviews`, `review_comments` | Commit, Rbac | `ReviewService`, `MergeabilityService` | 7 |
| **ReleaseModule** | Tag, SemVer doğrulama, release ve release notes | `releases` | Branch, Commit, Git, Rbac | `ReleaseService` | 8 |
| **IssueModule** | Issue yaşam döngüsü (numara PR'larla ortak), yorumlar, etiketler, atananlar, zaman çizelgesi, liste ve filtreler | `issues`, `issue_comments`, `issue_events`, `labels`, `issue_labels`, `issue_assignees` | Repository, Rbac, IssueLinks, Audit, Notification | `IssueService` | 11 |
| **IssueLinks** (alt katman) | PR açıklamasındaki `closes #N` bağları ve PR varsayılan dala merge edilince bağlı issue'ları kapatma. Web merge'i (PullRequest) ve push ile algılanan merge (RefUpdates) aynı yolu çağırır | `pull_request_issue_links` | Audit, Notification | `IssueLinkService` | 11 |
| **Mentions** (alt katman) | Issue/PR gövdesi, yorum, review ve satır yorumlarındaki `@kullanıcı` adlarını kaydeder ve okuyabilenlere bildirir (yeni adlar, en fazla 50); yanıtlardaki `mentions` alanını var olan kullanıcılara indirger (`MentionsInterceptor`); `@` önerileri (`GET /v1/repos/:ns/:repo/mentionable`). Issue ve PullRequest modülleri çağırır ([ADR-070](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-070)) | `mentions` | IssueLinks (erişim), Notification, Rbac, Repository (çözümleyici) | `MentionService`, `MentionsInterceptor` | 19 |
| **Suggestions** (alt katman) | PR satır yorumlarındaki kod önerilerini kaynak dala tek commit olarak uygular: satırların güncelliği, metin değiştirme, yorumları işaretleme, thread'i çözme, PR olayı, audit ([ADR-072](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-072)). Commit'i WebEdit'in yolundan yazar (dal koruması, secret taraması, CAS, ref olayları); WebEdit zaten PullRequest'e bağlı olduğundan bu iş PullRequest modülünde değil | `review_comments` (öneri kolonları) | WebEdit, Git, Rbac, Repository, Audit | `SuggestionService` | 20 |
| **CodeOwners** (alt katman) | Hedef daldaki CODEOWNERS dosyasını okur ve ayrıştırır (commit'e göre önbellek), PR'ın değişen dosyalarının sahiplerini bulur, sahipleri otomatik inceleyen olarak ekler (PR açılışı, taslaktan çıkış, kaynak dala push), merge için sahip onayı koşulunu hesaplar ([ADR-073](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-073)). PullRequest ve RefUpdates'in altında: ikisi de onu çağırır | `pull_request_reviewers.is_code_owner`, `protected_branches.require_code_owner_review` | Git, Rbac, NotificationWriter, Audit | `CodeOwnersService` | 21 |
| **SecurityAlerts** | Bağımlılık güvenlik uyarıları ([ADR-074](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-074)): OSV arşivlerini içe aktarır (ADMIN yüklemesi, günlük indirme `ADVISORY_SYNC_ENABLED`, `pnpm advisories:import`; kendi zip okuyucusu), varsayılan dalın lock dosyalarını kuyrukla tarar, paketleri SemVer/PEP 440 aralıklarıyla eşler, uyarıların yaşam döngüsünü tutar (açık, düzeldi, kapatıldı), yeni yüksek/kritik uyarıları BAKIMCI+'ya bildirir; "Güvenlik" sekmesi ve yönetim uçları. Tetikleyicisi (`DependencyScanTrigger`) RefUpdates ve repo yaşam döngüsünün altında | `security_advisories`, `security_advisory_packages`, `advisory_sources`, `repository_dependencies`, `dependency_scan_repos`, `security_alerts` | Git, Rbac, Repository (çözümleyici), NotificationWriter, Audit | `DependencyAlertsService`, `AdvisorySyncService`, `/api/v1/repos/:ns/:repo/security/alerts`, `/api/v1/admin/security/*` | 22 |
| **CiModule** | Dahili CI ([ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060)): çalıştırma listesi ve ayrıntısı, log, yeniden çalıştırma/iptal, commit durumları, CI secret'ları, izinli imajlar, runner'ın iç API'si (kiralama, kaynak kod, log, sonuç) | `ci_runs`, `ci_jobs`, `ci_steps`, `ci_log_chunks`, `ci_secrets`, `ci_allowed_images`, `ci_runners`, `commit_statuses` | CiTrigger, Repository, Rbac, Git, Audit, Notification | `CiService` | 12 |
| **CiTrigger** (alt katman) | Push (RefUpdates) ve PR açma/güncelleme/yeniden açma olayında, commit'teki `.tayyar/ci.yml`'e göre iş transaction'ı içinde çalıştırma oluşturur; commit başına tek çalıştırma; dalın sıradaki eski çalıştırmalarını iptal eder | – (`ci_runs`'a yazar) | Git | `CiTriggerService` | 12 |
| **NotificationModule** | Uygulama içi bildirimler (Faz 6: reviewer atama, PR olayları), e-posta ve tercihler (Faz 9, SMTP'ye bağlı) | `notifications`, `notification_preferences` | Rbac, Repository (okurken erişim kontrolü) | `NotificationWriter` (iş transaction'ında yazma), `/api/v1/notifications` | 6 (temel), 9 |
| **AuditLogModule** | Değiştirilemez denetim kaydı, sorgulama, dışa aktarma | `audit_logs` | Core | `AuditService.record()` | 2'de başlar, 9'da tamamlanır |

### 5.3 Modüller arası iletişim kuralları

1. **Senkron çağrı:** Yalnızca hedef modülün `exports` listesindeki servisler kullanılır. Başka modülün iç dosyalarına (`*.repository.ts`, iç DTO'lar) import yapılmaz.
2. **Tablo sahipliği:** Bir modül yalnızca kendi tablolarına yazar. Okuma için de sahibin servisi kullanılır. Aynı transaction'da birden fazla modülün yazması gerekiyorsa sahip modülün servisleri `Prisma.TransactionClient` alacak şekilde tasarlanır (Unit of Work).
3. **Domain event'leri** (in-process, `@nestjs/event-emitter`, [ADR-018](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-018)): Yan etkiler için kullanılır. Örnekler: `repository.pushed`, `pull_request.opened`, `pull_request.merged`, `review.submitted`, `user.password_changed`. Dinleyiciler idempotent yazılır. Kritik event'ler ileride transactional outbox'a taşınabilir.
4. **Yetki kontrolü** controller seviyesinde `PermissionGuard` ile, kaynak bazlı ikinci kontrol ise servis seviyesinde `AccessPolicy` ile yapılır (derinlemesine savunma).
5. **Döngüsüz yetki çözümleme:** `RbacModule` (Katman 2), `repositories` tablosunu okumak için `RepositoryModule`'e (Katman 3) bağımlı **olamaz**. Bunun yerine `RepositoryResolver` (Katman 3) slug'dan bir `ResourceContext` üretir ve bunu `AccessPolicy.can(user, action, ctx)`'e verir. `ResourceContext` şunları içerir: `repositoryId`, `namespaceKind`, `ownerUserId`, `projectId`, `isArchived`. Rbac yalnızca kendi üyelik tablolarını okur.
6. **Audit yazımı** iş transaction'ının içinde, `AuditService.record(tx, …)` ile yapılır. Git push gibi DB transaction'ı dışındaki olaylar post-receive'de ayrı transaction ile kaydedilir.

### 5.4 Modül içi yapı (standart)

```text
apps/api/src/modules/<modul>/
  <modul>.module.ts          # Nest modülü; exports = public API
  <modul>.controller.ts      # HTTP katmanı: doğrulama, guard, DTO <-> domain
  <modul>.service.ts         # iş kuralları (SOLID: tek sorumluluk)
  <modul>.repository.ts      # Prisma erişimi (yalnızca bu modülün tabloları)
  <modul>.policy.ts          # (gerekirse) kaynak bazlı yetki kuralları
  dto/                       # istek/yanıt şemaları (zod, packages/shared'dan)
  events/                    # bu modülün yayınladığı event tipleri
  *.spec.ts                  # unit testler kodun yanında
```

Mevcut `src/health` ve `src/prisma` çekirdek klasörleridir. Faz 1'de `src/core/` altına taşınmaları planlanır ([PHASE_1 planı](../development/PHASE_1_IMPLEMENTATION_PLAN.md)).

## 6. Monorepo yapısı

```text
tayyar/
  apps/
    web/                 # Next.js
    api/                 # NestJS (modular monolith)
    git-ssh/             # (Faz 5) OpenSSH erişim katmanı: forced command wrapper
  packages/
    shared/              # FE/BE ortak tipler, zod şemaları, sabitler (iş kuralı yok)
  infrastructure/
    docker/              # Dockerfile'lar
    nginx/               # nginx.conf ve site konfigürasyonları
  docs/
    architecture/  security/  decisions/  development/
  docker-compose.yml
  pnpm-workspace.yaml
  package.json
  .env.example
```

**Kurallar:** `packages/shared` hiçbir uygulamaya bağımlı olamaz. `apps/*` birbirini import edemez, paylaşılacak kod `packages/` altına taşınır.

## 7. Veri akışları

### 7.1 Web isteği (oturum açmış kullanıcı, sunucu tarafı render)

```mermaid
sequenceDiagram
    autonumber
    participant B as Tarayıcı
    participant N as Nginx
    participant W as Next.js
    participant A as NestJS API
    participant D as PostgreSQL
    participant G as Git storage

    B->>N: GET /proje-x/repo-y (session cookie)
    N->>W: proxy
    W->>A: GET /api/projects/proje-x/repos/repo-y (cookie forward)
    A->>D: session doğrula (token hash)
    A->>A: RBAC: repository.read?
    A->>D: repository metadata
    A->>G: git ls-tree / cat-file (README)
    A-->>W: JSON
    W-->>B: HTML (SSR)
```

### 7.2 HTTPS üzerinden clone/fetch

```mermaid
sequenceDiagram
    autonumber
    participant C as git istemcisi
    participant N as Nginx
    participant A as NestJS (GitHttpController)
    participant D as PostgreSQL
    participant G as git upload-pack

    C->>N: GET /proje-x/repo-y.git/info/refs?service=git-upload-pack
    N->>A: proxy → :3001/git/proje-x/repo-y.git/info/refs (buffering kapalı)
    A->>A: Basic auth: kullanıcı adı + PAT
    A->>D: PAT hash doğrula, süre, scope (repository:read), kullanıcı ACTIVE mi
    A->>A: RBAC: repository.read?
    A->>G: spawn git upload-pack --stateless-rpc --advertise-refs
    G-->>C: ref advertisement (stream)
    C->>N: POST /proje-x/repo-y.git/git-upload-pack
    N->>A: proxy
    A->>G: spawn git upload-pack --stateless-rpc (stdin/stdout stream)
    G-->>C: packfile (stream)
    A->>D: audit (repository.fetched, örnekleme ile)
```

### 7.3 SSH üzerinden push (protected branch kontrolü ile)

```mermaid
sequenceDiagram
    autonumber
    participant C as git istemcisi
    participant S as sshd (git-ssh)
    participant A as NestJS (iç API)
    participant R as git receive-pack
    participant H as pre-receive hook

    C->>S: ssh git@host git-receive-pack 'proje-x/repo-y.git'
    S->>A: AuthorizedKeysCommand → iç API :3101 (fingerprint)
    A-->>S: key ve sahibi ACTIVE ise forced command satırı, değilse boş (ret)
    S->>S: forced command: tayyar-serve (restrict, no-pty)
    S->>A: :3101 authorize(keyId, service, path)
    A-->>S: izin + repoId + kısa ömürlü hook token
    S->>R: exec git-receive-pack (UUID yolu)
    C->>R: packfile
    R->>H: ref güncellemeleri (old new ref)
    H->>A: POST :3101/internal/hooks/pre-receive (hook token)
    A->>A: branch protection, force push, silme ve izin kontrolü
    A-->>H: izin ver / reddet (mesaj ile)
    H-->>R: exit 0 / 1
    R-->>C: sonuç
    Note over R,A: post-receive hook ile repository.pushed event'i, audit ve PR güncellemesi
```

### 7.4 Pull request merge

```mermaid
sequenceDiagram
    autonumber
    participant U as Kullanıcı
    participant A as PullRequestService
    participant M as MergeabilityService
    participant L as PostgreSQL advisory lock
    participant G as GitWriter

    U->>A: POST /api/.../pulls/42/merge (CSRF token)
    A->>A: RBAC: pull_request.merge?
    A->>M: onay sayısı, zorunlu reviewer, protected branch, CI (ileride)
    M-->>A: uygun / değil (gerekçe)
    A->>L: pg_advisory_xact_lock(repoId)
    A->>G: merge-tree --write-tree ve commit-tree
    A->>G: update-ref refs/heads/main yeni-sha beklenen-eski-sha (CAS)
    A->>A: PR durumu MERGED, merge_commit_sha
    A-->>U: 200
    Note over A: event pull_request.merged ile bildirim ve audit
```

### 7.5 Tarayıcıdan dosya değişikliği ([ADR-067](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-067))

```mermaid
sequenceDiagram
    autonumber
    participant U as Kullanıcı (editör / yükleme)
    participant A as WebCommitService
    participant G as GitWriter
    participant S as SecretScanService
    participant R as RefUpdatesService

    U->>A: POST /v1/repos/:ns/:repo/commits (değişiklikler, dal, baseOid, hedef)
    A->>A: repository.push, arşiv, yazma kapısı, yol ve boyut sınırları
    A->>A: dal kuralları ve dal koruması (push'la aynı fonksiyon)
    A->>G: dal ucu baseOid'den ilerlediyse aynı dosyalar değişti mi? (değiştiyse 409 file_changed)
    G->>G: hash-object → ls-tree/mktree (alttan üste) → commit-tree
    A->>S: yeni commit'te secret taraması (bulgu → 422, ref değişmez)
    A->>G: update-ref refs/heads/<dal> (CAS) veya yeni dal (oluştur)
    A->>R: applied(): CI, Pages, PR ucu, bildirim, pushedAt; audit repository.file_committed
    A-->>U: commit (ve yeni dalda açılan PR)
```

### 7.6 Kod araması ([ADR-068](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-068))

```mermaid
sequenceDiagram
    autonumber
    participant R as RefUpdatesService
    participant Q as code_search_repos (kuyruk)
    participant I as CodeIndexer (zamanlayıcı)
    participant G as GitReader
    participant D as code_search_files
    participant U as Kullanıcı
    participant S as CodeSearchService

    R->>Q: varsayılan dal ilerledi → QUEUED (push, web commit, merge)
    I->>Q: kirala (FOR UPDATE SKIP LOCKED)
    I->>G: ls-tree -r (ağaç), OID'i değişen dosyalar için cat-file --batch
    I->>D: metin dosyalarını yaz / sil (dizin dışı kurallar, sınırlar)
    I->>Q: READY, commit_sha
    U->>S: GET /v1/search/code?q= (veya repo içinde)
    S->>S: sorguyu ayrıştır, yetki filtresi (üyelik / repository.read)
    S->>D: parametreli LIKE + pg_trgm GIN, 5 sn sınır
    S-->>U: dosyalar, satır grupları, vurgu aralıkları, yan filtre sayıları
```

### 7.7 Bağımlılık güvenlik uyarıları ([ADR-074](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-074))

```mermaid
sequenceDiagram
    autonumber
    participant A as ADMIN / zamanlayıcı / komut
    participant S as AdvisorySyncService
    participant O as OSV deposu (yalnızca çevrimiçi)
    participant I as AdvisoryImporter
    participant R as RefUpdatesService
    participant Q as dependency_scan_repos (kuyruk)
    participant J as DependencyScanJobs
    participant M as DependencyAlertsService
    participant N as NotificationWriter

    A->>S: arşiv yükle (202) / Şimdi güncelle / günlük kontrol
    S->>O: GET /<ekosistem>/all.zip (If-None-Match) — repo bilgisi gitmez
    S->>I: zip'i akışla oku, tek transaction'da değiştir
    I->>M: tüm repoları kayıtlı paketlerle yeniden eşle (git okuması yok)
    R->>Q: varsayılan dal ilerledi → QUEUED
    J->>Q: kirala (FOR UPDATE SKIP LOCKED)
    J->>M: ls-tree + lock dosyalarını oku, ayrıştır
    M->>M: repository_dependencies'i yenile, uyarıları aç / düzelt / yeniden aç
    M->>N: yeni yüksek/kritik uyarılar → BAKIMCI ve SAHİP (tek bildirim)
```

## 8. Adres (URL) şeması

| Amaç | Desen |
|---|---|
| Web arayüzü | `https://git.<sirket>/<namespace>/<repo>` |
| REST API | `https://git.<sirket>/api/...` |
| Git HTTPS | `https://git.<sirket>/<namespace>/<repo>.git` |
| Git SSH | `git@git.<sirket>:<namespace>/<repo>.git` |
| Ham dosya | `https://git.<sirket>/raw/<namespace>/<repo>/<ref>/<yol>`. Ayrı origin değerlendirilecek: [ADR-020](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-020) |

`<namespace>` ya bir **kullanıcı adıdır** (kişisel repo, ör. `/ensar/deneme`) ya da bir **proje slug'ıdır** (ekip reposu, ör. `/odeme-sistemi/api`). İkisi aynı ad uzayını paylaşır, dolayısıyla aynı ad hem kullanıcıya hem projeye verilemez ([ADR-025](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-025)). `api`, `raw`, `admin`, `login`, `settings`, `explore`, `_next` gibi adlar **rezervedir**.

**Görünürlük:** Tüm repolar private'tır. Kullanıcı yalnızca sahibi olduğu, collaborator olarak eklendiği veya üyesi olduğu projedeki repoları görür. `ADMIN` ve `AUDITOR` rolleri tüm repoları görür ([ADR-026](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-026), [SECURITY_ARCHITECTURE §4](SECURITY_ARCHITECTURE.md#4-yetkilendirme-rbac)).

**Smart HTTP yönlendirmesi ([ADR-032](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-032)):** API'nin tüm rotaları `/api` global prefix'i altındadır. Bu yüzden Git istemcisinin kullandığı public yol API'ye doğrudan gidemez. Nginx yalnızca şu üç desene uyan istekleri API'nin prefix dışı tutulan `/git/...` rotalarına eşler:
- `^/<ns>/<repo>\.git/info/refs$` (`service` parametresi `git-upload-pack` veya `git-receive-pack` olmalı),
- `^/<ns>/<repo>\.git/git-upload-pack$`,
- `^/<ns>/<repo>\.git/git-receive-pack$`.

Diğer her `*.git/*` yolu **404** döner. Dumb HTTP protokolü (repo dosyalarını statik sunmak) yoktur. Geliştirmede aynı eşleme Next.js `rewrites` ile yapılır.

**Ad değişikliği:** Kullanıcı adı, proje slug'ı ve repo adı Faz 2–8 boyunca **değiştirilemez**. Yeniden adlandırma ve eski URL'den yönlendirme (`namespace_redirects`) ertelenmiştir ([ARCHITECTURE_REVIEW](ARCHITECTURE_REVIEW.md#3-ertelenmesi-gereken-özellikler)). Sahiplik devri ise ad değiştirmeden yapılabilir.

## 9. Frontend mimarisi

- **Next.js App Router.** Sayfalar varsayılan olarak Server Component'tir. Veri sunucu tarafında API'den çekilir. Kullanıcının session cookie'si ve **istemci IP'si** (`X-Forwarded-For`, Nginx'ten gelen değer korunarak) iletilir. API yalnızca güvenilir proxy listesindeki adreslerden (Nginx, web) gelen `X-Forwarded-For` değerine güvenir. Aksi halde audit kayıtları ve IP bazlı rate limit, istemci yerine web container'ının IP'sini görür.
- **Durum değiştiren istekler (mutation)** yalnızca tarayıcıdan `/api/...` adresine CSRF token ile yapılır. Next.js **Server Actions mutation için kullanılmaz**: tek bir CSRF ve Origin kontrol noktası kalır.
- **İş kuralı ve yetki kararı frontend'de yoktur.** Buton gizleme yalnızca kullanıcı deneyimi içindir; asıl kontrol API'dedir.
- **Same-origin API.** Tarayıcı yalnızca kendi origin'ine istek atar: geliştirmede Next.js `rewrites`, üretimde Nginx. CORS gerekmez ([ADR-009](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-009)).
- **Kullanıcı içeriği** (Markdown/README, yorumlar, dosya içeriği) sanitize edilerek render edilir. `dangerouslySetInnerHTML` yalnızca sanitize edilmiş çıktı ile ve code review onayıyla kullanılır.
- **Ortak tipler ve şemalar** `packages/shared` içindeki zod şemalarından türetilir ([ADR-022](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-022)).

## 10. Çapraz kesen konular

| Konu | Karar |
|---|---|
| Konfigürasyon | Kök `.env` (geliştirme). Üretimde ortam değişkenleri ve `*_FILE` ile Docker secret dosyaları. Açılışta şema doğrulaması yapılır, eksik değişkende uygulama başlamaz. |
| Hata formatı | `{ "error": { "code": "REPOSITORY_NOT_FOUND", "message": "...", "requestId": "..." } }`. Stack trace dışarı verilmez. |
| Loglama | JSON yapılandırılmış log, her istekte `requestId`. Parola, token, cookie ve PAT **loglanmaz** (redaction). |
| Zaman | Tüm zamanlar UTC ve `timestamptz`. |
| Kimlikler | UUIDv7 (zaman sıralı). Kullanıcıya görünen PR numarası repository bazlı artan tam sayıdır. |
| API sürümleme | `/api/v1/...` ile Faz 2'den itibaren. Health endpoint sürümsüz kalır. |
| Testler | Unit (Vitest, kodun yanında). E2E gerçek PostgreSQL ve gerçek `git` binary ile, geçici dizinlerde. |
| Health | `GET /api/health/live`: süreç ayakta mı (DB'ye bakmaz). Container healthcheck bunu kullanır, böylece DB kesintisi API'nin yeniden başlatılmasına yol açmaz. `GET /api/health/ready`: DB erişimi (ileride Git storage yazılabilirliği). Nginx ve izleme bunu kullanır. Geriye uyumluluk için mevcut `GET /api/health` = `ready`. |
| Zamanlanmış işler | `@nestjs/schedule` ile in-process çalışır. Her iş `pg_try_advisory_lock` ile tek çalıştırıcı garantisi alır ([ADR-030](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-030)). Örnekler: session ve token temizliği, `trash/` temizliği, Git bakımı, audit mühürleme. |
| Kapanış | `SIGTERM` geldiğinde yeni Git transport isteği kabul edilmez, aktif `upload-pack`/`receive-pack` süreçlerinin bitmesi en fazla 60 sn beklenir, sonra süreçler sonlandırılır. |
| DB bağlantısı | Uygulama `tayyar_app` rolüyle (yalnızca DML) bağlanır. Migration'lar `tayyar_migrator` rolüyle çalışır. Superuser yalnızca kurulum içindir ([ADR-028](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-028)). |

## 11. Ölçeklenebilirlik ve sınırlar

- **Hedef:** tek sunucu, yüzlerce kullanıcı, binlerce repository. Dikey ölçekleme yeterli kabul edilir.
- **Yatay ölçeklemenin önündeki engeller:** Git storage yerel dosya sistemindedir ve rate limit sayaçları in-memory tutulur. Birden fazla `api` instance'ı gerekirse Redis (rate limit, session cache) ve paylaşımlı storage gerekir. Bu ihtiyaç doğarsa ADR açılır.
- Uzun süren Git işlemleri (büyük clone'lar) stream edilir ve bellekte tutulmaz. Zaman aşımı ve boyut limitleri [GIT_ENGINE_DESIGN §10](GIT_ENGINE_DESIGN.md#10-performans-ve-limitler) bölümündedir.

## 12. Açık sorular (onay gerekiyor)

| # | Soru | Etkisi |
|---|---|---|
| ~~Q1~~ | ~~Kişisel repository olacak mı?~~ **Cevaplandı (2026-12-03):** Evet. Tüm repolar private, sahip collaborator ekler, yöneticiler hepsini görür ([ADR-025](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-025), [ADR-026](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-026)). | – |
| Q1a | ~~Şirket sahibi `ADMIN` mi `AUDITOR` mı? Ekip projesini kim oluşturabilir?~~ **Cevaplandı (2026-12-03):** şirket sahibi `AUDITOR`, sistem yöneticisi `ADMIN`; proje oluşturma `ADMIN` ve `PROJECT_MANAGER` ([ADR-026](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-026), [ADR-035](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-035)) | RBAC (Faz 3) |
| Q2 | ~~Kimlik kaynağı?~~ **Faz 2 için yanıt (2026-12-03):** yerel kullanıcılar, açık kayıt yok; LDAP/SSO ertelendi ([ADR-036](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-036)) | AuthModule tasarımı |
| Q3 | Kullanıcı ve repository sayısı, en büyük repository boyutu tahmini nedir? **Faz 4 (2026-12-06):** henüz belli değil; varsayılan limitlerle ilerleniyor, tümü ortam değişkeniyle ayarlanabilir ([ADR-039](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-039) §8). | Limitler, disk ve yedek planı |
| Q4 | Bildirimler için şirket SMTP sunucusu kullanılabilir mi? | NotificationModule (Faz 9), self-servis parola sıfırlama (ADR-031) |
| Q7 | ~~SSH portu?~~ **Cevaplandı (2026-12-03):** host `2222` → container `22` ([ADR-013](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-013)) | git-ssh, kullanıcı remote URL'leri (Faz 5) |
| Q8 | ~~Yedekleme hedefleri?~~ **Cevaplandı (2026-12-03):** RPO ≤ 1 saat, RTO ≤ 4 saat ([ADR-034](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-034)) | Yedekleme tasarımı (Faz 9–10) |
| Q5 | Domain adı ve TLS sertifika kaynağı nedir (şirket içi CA mı, kamuya açık CA mı)? | Nginx, Faz 10 |
| Q6 | Git LFS ihtiyacı var mı? | Storage ve transport (şu an kapsam dışı) |
