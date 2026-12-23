# Veritabanı Tasarımı

> **Durum:** v3 (Faz 2 kararları işlendi) · **Tarih:** 2026-12-03
> İlgili: [SYSTEM_ARCHITECTURE](SYSTEM_ARCHITECTURE.md) · [SECURITY_ARCHITECTURE](SECURITY_ARCHITECTURE.md)

PostgreSQL 18 ve Prisma 7 (driver adapter: `@prisma/adapter-pg`) kullanılır. Git verisinin kendisi (commit, tree, blob) **veritabanında tutulmaz**. Tek doğruluk kaynağı bare repository'dir. Veritabanı yalnızca platform metadata'sını tutar.

---

## 1. Konvansiyonlar

| Konu | Kural |
|---|---|
| Tablo/kolon adı | `snake_case`, tablolar çoğul (`pull_requests`). Prisma modeli `PascalCase` tekil, `@@map` / `@map` ile eşlenir. |
| Birincil anahtar | `id uuid`, **UUIDv7** (`@default(uuid(7)) @db.Uuid`). Zaman sıralı olduğu için index dostudur. |
| Zaman | `timestamptz` (`@db.Timestamptz(6)`), UTC. Her tabloda `created_at`, değişebilen tablolarda `updated_at` bulunur. |
| Silme | İş açısından önemli kayıtlar (projects, repositories) **soft delete** ile silinir (`deleted_at`). Diğerleri hard delete edilir. Audit log asla silinmez. |
| Enum | PostgreSQL native enum (Prisma `enum`). |
| Para/sayaç | `integer` / `bigint`. Sayaç artırımı `UPDATE ... RETURNING` ile atomik yapılır. |
| Gizli veri | Token ve parolalar **asla düz metin tutulmaz**: parola Argon2id, token SHA-256. TOTP secret AES-256-GCM ile şifrelenir. |
| İsimlendirme alanları | `slug` / `username` küçük harf ve kanonik biçimde saklanır, uygulama girişte normalize eder ([ADR-024](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-024)). |
| Yabancı anahtar | Her FK için index tanımlanır. `onDelete` politikası [§3.1](#31-yabancı-anahtar-silme-politikası) tablosuna göre seçilir. |
| SQL | Ham SQL yalnızca `$queryRaw` tagged template ile yazılır (parametreli). `$queryRawUnsafe` **yasaktır**. |

## 2. Varlık-ilişki diyagramları

### 2.1 Kimlik ve kimlik doğrulama (Faz 2, SSH key: Faz 5)

Faz 2 migration'ının kesin hali. Ayrıntılı kısıtlar ve migration adımları: [§6](#6-faz-2-migration-tasarımı).

```mermaid
erDiagram
    users ||--o| namespaces : "kisisel namespace"
    users ||--o{ sessions : "oturum"
    users ||--o| mfa_factors : "MFA (en fazla 1)"
    users ||--o{ recovery_codes : "kurtarma"
    users ||--o{ personal_access_tokens : "PAT"
    users ||--o{ ssh_keys : "SSH key (Faz 5)"
    users ||--o{ password_reset_tokens : "aktivasyon / sifirlama"

    users {
        uuid id PK "UUIDv7"
        text username UK "3-32, ^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$"
        text email UK "kucuk harf"
        text display_name
        text password_hash "argon2id PHC, aktivasyona kadar NULL"
        enum system_role "ADMIN | AUDITOR | PROJECT_MANAGER | USER"
        enum status "ACTIVE | SUSPENDED | DEACTIVATED"
        timestamptz password_changed_at
        timestamptz last_login_at
        int failed_login_count
        timestamptz locked_until
        timestamptz suspended_at
        uuid created_by_id FK "NULL = CLI ile ilk ADMIN"
        timestamptz created_at
        timestamptz updated_at
    }
    namespaces {
        uuid id PK
        text path UK "kullanici adi / proje slug"
        enum kind "USER | PROJECT"
        uuid user_id UK, FK "kind=USER"
        timestamptz created_at
    }
    sessions {
        uuid id PK
        uuid user_id FK
        bytea token_hash UK "sha256(token)"
        enum state "MFA_PENDING | MFA_ENROLLMENT | ACTIVE"
        int mfa_failed_attempts
        inet ip
        text user_agent
        timestamptz created_at
        timestamptz last_seen_at
        timestamptz idle_expires_at
        timestamptz absolute_expires_at
        timestamptz revoked_at
        text revoked_reason "logout | rotated | password_changed | suspended ..."
    }
    mfa_factors {
        uuid id PK
        uuid user_id UK, FK
        enum type "TOTP"
        bytea secret_encrypted "AES-256-GCM: iv + sifreli + tag"
        text key_id "sifreleme anahtari surumu"
        bigint last_used_step "TOTP replay korumasi"
        timestamptz confirmed_at "NULL = kurulum yarim"
        timestamptz created_at
    }
    recovery_codes {
        uuid id PK
        uuid user_id FK
        bytea code_hash UK "sha256, 80 bit kod"
        timestamptz used_at
        timestamptz created_at
    }
    personal_access_tokens {
        uuid id PK
        uuid user_id FK
        text name
        text token_prefix "gosterim icin ilk karakterler"
        bytea token_hash UK "sha256"
        text_array scopes "api:read, api:write, repository:read, repository:write"
        timestamptz expires_at "zorunlu, en fazla 365 gun"
        timestamptz last_used_at
        inet last_used_ip
        timestamptz revoked_at
        timestamptz created_at
    }
    ssh_keys {
        uuid id PK
        uuid user_id FK
        text fingerprint_sha256 UK
        text public_key
        timestamptz created_at
    }
    password_reset_tokens {
        uuid id PK
        uuid user_id FK
        bytea token_hash UK "sha256"
        enum purpose "ACTIVATION | RESET"
        uuid created_by_id FK "ADMIN; NULL = CLI"
        timestamptz expires_at "24 saat"
        timestamptz used_at
        timestamptz revoked_at "yeni token uretilince"
        timestamptz created_at
    }
```

### 2.2 Organizasyon, repository ve erişim (Faz 3–5)

Her repository bir **namespace**'e aittir. Namespace ya bir kullanıcıdır (kişisel repo) ya da bir projedir (ekip reposu). URL'deki ilk bölüm (`/<namespace>/<repo>`) kullanıcı adı ile proje slug'ı arasında çakışmamalıdır. Bu yüzden ikisi ortak `namespaces` tablosunda tek bir `path` alanı üzerinden unique tutulur ([ADR-025](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-025)).

**Görünürlük kolonu yoktur.** Tüm repository'ler private'tır. Public ya da "şirket içi herkese açık" repo kavramı yoktur ([ADR-025](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-025)).

```mermaid
erDiagram
    users ||--o| namespaces : "kisisel namespace"
    projects ||--|| namespaces : "proje namespace"
    namespaces ||--o{ repositories : "icerir"
    projects ||--o{ project_members : "uyeler"
    repositories ||--o{ repository_members : "collaborator"
    repositories ||--o{ protected_branches : "kurallar"
    users ||--o{ project_members : "uye"
    users ||--o{ repository_members : "uye"

    namespaces {
        uuid id PK
        text path UK "kucuk harf, kullanici adi veya proje slug, rezerve adlar yasak"
        enum kind "USER | PROJECT"
        uuid user_id UK "kind=USER ise dolu"
        uuid project_id UK "kind=PROJECT ise dolu"
        timestamptz created_at
        timestamptz updated_at
    }
    projects {
        uuid id PK
        text name
        text description
        uuid created_by FK
        timestamptz deleted_at
        timestamptz created_at
        timestamptz updated_at
    }
    project_members {
        uuid project_id PK, FK
        uuid user_id PK, FK
        enum role "OWNER | MAINTAINER | DEVELOPER | REPORTER"
        uuid granted_by FK
        timestamptz created_at
    }
    repositories {
        uuid id PK "storage yolu bu id'den turetilir"
        uuid namespace_id FK
        text slug "namespace icinde unique"
        text description
        uuid created_by FK
        text default_branch "main"
        int next_number "atomik sayac (PR ve issue ortak, Faz 11)"
        bigint size_bytes "periyodik guncellenir"
        bool is_archived
        bool is_empty
        timestamptz pushed_at
        timestamptz deleted_at
        timestamptz created_at
        timestamptz updated_at
    }
    repository_members {
        uuid repository_id PK, FK
        uuid user_id PK, FK
        enum role "MAINTAINER | DEVELOPER | REPORTER"
        uuid granted_by FK
        timestamptz created_at
    }
    protected_branches {
        uuid id PK
        uuid repository_id FK
        text pattern "main, release/* (glob)"
        bool allow_force_push "varsayilan false"
        bool allow_deletion "varsayilan false"
        bool require_pull_request "dogrudan push yasak, varsayilan true"
        int required_approvals "varsayilan 1"
        bool dismiss_stale_approvals "varsayilan true"
        bool block_on_changes_requested "varsayilan true"
        bool require_code_owner_review "varsayilan false (Faz 21)"
        text push_min_role "DEVELOPER | MAINTAINER | OWNER, varsayilan MAINTAINER"
        text merge_min_role "DEVELOPER | MAINTAINER | OWNER, varsayilan DEVELOPER"
        uuid created_by_id FK
        timestamptz created_at
        timestamptz updated_at
    }
```

- `namespaces`: `CHECK ((kind = 'USER' AND user_id IS NOT NULL AND project_id IS NULL) OR (kind = 'PROJECT' AND project_id IS NOT NULL AND user_id IS NULL))`. Kullanıcı oluşturulurken kişisel namespace'i, proje oluşturulurken proje namespace'i **aynı transaction'da** oluşturulur.
- `UNIQUE (namespace_id, slug)` aktif repository'ler için geçerlidir. Soft delete edilmiş kayıtlar için partial unique index kullanılır: `WHERE deleted_at IS NULL`. Prisma şemasında ifade edilemediğinden migration SQL'ine elle eklenir.
- `protected_branches`: `UNIQUE (repository_id, pattern)`.
- `repository_members` (collaborator):
  - **Kişisel repo'da** sahibi dışındaki herkesin tek erişim yoludur. Sahip, sistemdeki kullanıcıları buraya ekler.
  - **Proje repo'sunda** proje rolünü yalnızca yükseltir.
  - Etkin rolün hesaplanması: [SECURITY_ARCHITECTURE §4](SECURITY_ARCHITECTURE.md#4-yetkilendirme-rbac).
- Kişisel repo'nun sahibi `namespaces.user_id`'dir. Sahip `repository_members`'a yazılmaz, yetkisi kodda `OWNER` olarak çözülür.

### 2.3 İş birliği: PR, review, release (Faz 6–8)

```mermaid
erDiagram
    repositories ||--o{ pull_requests : "PR"
    pull_requests ||--o{ pull_request_reviewers : "atanan"
    pull_requests ||--o{ pr_comments : "sohbet"
    pull_requests ||--o{ reviews : "review"
    pull_requests ||--o{ pull_request_events : "zaman cizelgesi"
    reviews ||--o{ review_comments : "satir yorumlari"
    repositories ||--o{ releases : "release"
    users ||--o{ pull_requests : "yazar"

    pull_requests {
        uuid id PK
        uuid repository_id FK
        int number "repository icinde unique"
        text title
        text body
        uuid author_id FK
        text source_branch
        text target_branch
        text head_sha "son bilinen kaynak commit"
        text base_sha "merge-base"
        enum state "OPEN | CLOSED | MERGED"
        bool is_draft
        enum merge_method "MERGE | SQUASH"
        text merge_commit_sha
        uuid merged_by FK
        timestamptz merged_at
        timestamptz closed_at
        timestamptz created_at
        timestamptz updated_at
    }
    pull_request_reviewers {
        uuid pull_request_id PK, FK
        uuid user_id PK, FK
        bool is_required
        bool is_code_owner "Faz 21: CODEOWNERS ile eklendi"
        uuid requested_by FK
        timestamptz created_at
    }
    pr_comments {
        uuid id PK
        uuid pull_request_id FK
        uuid author_id FK
        text body
        timestamptz edited_at
        timestamptz deleted_at
        timestamptz created_at
    }
    pull_request_events {
        uuid id PK
        uuid pull_request_id FK
        uuid actor_id FK "null = sistem"
        text type "opened, pushed, renamed, closed, merged ..."
        jsonb metadata "eski/yeni SHA, force, reviewer; gizli veri yok"
        timestamptz created_at
    }
    reviews {
        uuid id PK
        uuid pull_request_id FK
        uuid reviewer_id FK
        enum state "APPROVED | CHANGES_REQUESTED | COMMENTED | DISMISSED"
        text commit_sha "review edilen head"
        text body
        uuid dismissed_by_id FK "null = sistem (eski onay)"
        text dismiss_reason
        timestamptz dismissed_at
        timestamptz submitted_at
    }
    review_comments {
        uuid id PK
        uuid review_id FK
        uuid pull_request_id FK "sorgu icin, review ile ayni"
        uuid author_id FK "review eden ile ayni"
        uuid in_reply_to_id FK "kok yorum; yanitlar tek seviye"
        text path
        enum side "OLD | NEW"
        int start_line "aralik basi, null = tek satir (Faz 20)"
        int line
        text commit_sha "yazildigi head"
        text base_sha "yazildigi merge base"
        text diff_hunk "aralik + en cok 3 satir oncesi"
        text body
        timestamptz resolved_at "yalnizca kok yorumda"
        uuid resolved_by_id FK
        timestamptz edited_at
        timestamptz deleted_at
        timestamptz created_at
        text suggestion_applied_commit_sha "Faz 20"
        uuid suggestion_applied_by_id FK
        timestamptz suggestion_applied_at
    }
    releases {
        uuid id PK
        uuid repository_id FK
        text tag_name "SemVer, vX.Y.Z"
        text target_sha
        text title
        text notes "markdown"
        bool is_prerelease
        bool is_draft
        uuid author_id FK
        timestamptz published_at "taslakta null"
        timestamptz created_at
        timestamptz updated_at
    }
```

- `pull_requests`: `UNIQUE (repository_id, number)`. Aynı kaynak ve hedef için tek açık PR: partial unique index yerine (§5, Prisma drift'i) `open_source_branch` kolonu kullanılır. PR açıkken `source_branch` ile aynıdır, kapanınca `NULL` olur; `UNIQUE (repository_id, open_source_branch, target_branch)` ve CHECK `pull_requests_open_source_branch` bunu garanti eder (`active_slug` deseniyle aynı). Diğer CHECK'ler (Faz 6 migration'ı): başlık 1–256, gövde ≤ 65 536, kaynak ≠ hedef, SHA biçimi (SHA-1 veya SHA-256 hex), `closed_at` yalnızca kapalı/merge edilmiş PR'da, merge alanları yalnızca `MERGED` durumunda (`merged_at` ve `merged_by_id` zorunlu; doğrudan push ile tespit edilen merge'de `merge_method` boş).
- `pull_request_events` ([ADR-042](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-042) §5): PR zaman çizelgesi; audit kaydının yerine geçmez. İndeks `(pull_request_id, created_at)`. Türler (CHECK): `opened`, `pushed`, `title_changed`, `ready_for_review`, `converted_to_draft`, `review_requested`, `review_request_removed`, `closed`, `reopened`, `merged`, `branch_deleted`, `branch_restored`, `review_dismissed` (Faz 7), `suggestions_applied` (Faz 20, [ADR-072](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-072)), `code_owners_requested` (Faz 21, [ADR-073](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-073); aktör `null`, platformun kendisi); `metadata` bir JSON nesnesidir.
- `pr_comments`: yumuşak silmede `deleted_at` dolar ve `body` boşaltılır (CHECK `pr_comments_body`: silinmemişse 1–65 536 karakter, silinmişse boş).
- `releases` ([ADR-044](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-044)): `UNIQUE (repository_id, tag_name)`. CHECK'ler (Faz 8 migration'ı): `tag_name` `v` + SemVer 2.0.0 deseni ve ≤ 255 karakter, başlık 1–256, notlar ≤ 65 536, `target_sha` SHA biçimi, `published_at` yalnızca ve her zaman yayınlanmış (`is_draft = false`) release'te dolu. İndeks `(repository_id, published_at)`. `author_id → users` `RESTRICT` (kullanıcılar silinmez, askıya alınır).
- Satır yorumları `commit_sha + base_sha + path + side + line` ile sabitlenir. Konum saklanmaz: okurken yorumun commit'i ile güncel head arasındaki diff'ten kaydırılır, satır değişmişse yorum "outdated" sayılır ([ADR-043](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-043) §11). Yanıtlar kendi `COMMENTED` review'larıyla yazılır ve `in_reply_to_id` kök yorumu gösterir (CHECK: kök yorumun kendisi yanıt değildir; çözümleme alanları yalnızca kökte). Silme yumuşaktır (`pr_comments` ile aynı). CHECK'ler: `side`, `line ≥ 1`, SHA biçimi, `diff_hunk` ≤ 65 536 (Faz 20'ye kadar 4 096), gövde 1–65 536 (silinmişse boş). İndeks `(pull_request_id, created_at)`. Faz 20 ([ADR-072](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-072)): `start_line` aralığın ilk satırıdır (CHECK: `1 ≤ start_line < line`, en fazla 50 satır, yalnızca kök yorumda); aralık okurken satır satır kaydırılır, içindeki bir satır değişmişse yorum "outdated" olur. `suggestion_applied_*` üçlüsü yorumdaki önerinin uygulandığı commit'i, uygulayanı ve zamanı tutar (CHECK: üçü birlikte); `suggestion_applied_by_id → users` `RESTRICT`, indeksli.
- `reviews` (ADR-043 §6–7): CHECK: `DISMISSED` ise `dismissed_at` dolu; gövde ≤ 65 536; SHA biçimi. İndeks `(pull_request_id, reviewer_id, submitted_at)`. Etkili karar, `COMMENTED` olmayan son review'dur.
- `protected_branches` (ADR-043 §1–3): CHECK: desen 1–255 karakter, `required_approvals` 0–10, roller `DEVELOPER | MAINTAINER | OWNER` (`push_min_role` ve `merge_min_role`, enum değil metin + CHECK). `UNIQUE (repository_id, pattern)`; repo başına en çok 50 kural uygulamada. Faz 21 ([ADR-073](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-073)): `require_code_owner_review` açıksa değişen her dosya için CODEOWNERS sahiplerinden birinin onayı gerekir; birden çok kural uyuyorsa biri yeterlidir. CODEOWNERS dosyası veritabanında değil, hedef dalda durur; `pull_request_reviewers.is_code_owner` yalnızca inceleyenin nasıl eklendiğini gösterir, onay koşulunu her seferinde dosya belirler.

### 2.4 Denetim ve bildirim (Faz 2 / Faz 9)

```mermaid
erDiagram
    users ||--o{ notifications : "alici"
    users ||--o{ audit_logs : "actor"

    audit_logs {
        bigint seq PK "identity, kesintisiz sira (zincir icin)"
        uuid id UK
        timestamptz occurred_at
        uuid actor_id FK "null = sistem"
        text actor_username "anlik kopya, ad degisse de okunur"
        enum actor_type "USER | SYSTEM | TOKEN | SSH_KEY"
        bool admin_override "baskasinin kaynagina yonetici erisimi"
        text action "auth.login.succeeded, repo.created ..."
        text target_type
        uuid target_id
        uuid namespace_id "filtreleme icin"
        uuid repository_id "filtreleme icin"
        inet ip
        text user_agent
        text request_id
        jsonb metadata "gizli veri icermez"
        bytea chain_hash "muhurleme isi doldurur (Faz 9)"
        timestamptz sealed_at
    }
    notifications {
        uuid id PK
        uuid user_id FK
        text type
        uuid repository_id FK "erisim filtresi, purge ile silinir"
        uuid pull_request_id FK
        jsonb payload
        timestamptz read_at
        timestamptz created_at
    }
```

### 2.5 Issue'lar (Faz 11, [ADR-058](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-058))

```mermaid
erDiagram
    repositories ||--o{ issues : "issue"
    repositories ||--o{ labels : "etiket tanimi"
    issues ||--o{ issue_comments : "sohbet"
    issues ||--o{ issue_events : "zaman cizelgesi"
    issues ||--o{ issue_labels : ""
    labels ||--o{ issue_labels : ""
    issues ||--o{ issue_assignees : "atanan"
    users ||--o{ issue_assignees : ""
    pull_requests ||--o{ pull_request_issue_links : "closes #N"
    issues ||--o{ pull_request_issue_links : ""
    issues ||--o{ notifications : "issue bildirimi"

    issues {
        uuid id PK
        uuid repository_id FK
        int number "repository icinde unique, PR ile ortak sayac"
        text title "1-256"
        text body "<= 65536"
        uuid author_id FK
        enum state "OPEN / CLOSED"
        enum close_reason "COMPLETED / NOT_PLANNED, kapaliyken dolu"
        uuid closed_by_id FK
        timestamptz closed_at
        int comment_count "liste siralamasi icin"
    }
    labels {
        uuid id PK
        uuid repository_id FK
        text name "1-50, lower(name) repo icinde unique"
        text color "#rrggbb"
        text description "<= 100"
    }
```

- Silme: repo silinince (purge) hepsi cascade; etiket silinince `issue_labels` cascade (zaman çizelgesinde ad metin olarak kalır); kullanıcılar `Restrict` (silinmez, askıya alınır).
- `issue_events` yalnızca eklenir (`tayyar_app`: `INSERT`, `SELECT`). `pull_request_issue_links` PR açıklaması her kaydedildiğinde yeniden yazılır.
- Index'ler: `issues (repository_id, state, number DESC)`, `issues (repository_id, updated_at)`, `issue_labels (label_id)`, `issue_assignees (user_id)`, `issue_comments (issue_id, created_at)`, `notifications (issue_id)`.

### 2.6 Dahili CI (Faz 12, [ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060))

```mermaid
erDiagram
    repositories ||--o{ ci_runs : "calistirma"
    ci_runs ||--o{ ci_jobs : "is"
    ci_jobs ||--o{ ci_steps : "adim"
    ci_jobs ||--o{ ci_log_chunks : "log parcasi"
    repositories ||--o{ ci_secrets : "CI secret"
    repositories ||--o{ commit_statuses : "kontrol"
    ci_jobs |o--o{ commit_statuses : "ci/<is>"
    ci_runs |o--o{ notifications : "ci_failed"

    ci_runs {
        uuid id PK
        uuid repository_id FK
        int number "repo icinde unique (next_ci_run_number)"
        text sha "40/64 hex"
        text branch "dal adi (PR icin kaynak dal)"
        text title "commit konusu, <= 200 (liste Git'e gitmeden)"
        enum event "push / pull_request / rerun"
        enum state "queued / running / success / failure / error / cancelled"
        text config_error "yapilandirma hatasi (satiriyla)"
    }
    ci_jobs {
        uuid id PK
        uuid run_id FK
        text name "run icinde unique"
        int position "ci.yml sirasi, run icinde unique"
        text image "izin listesinde"
        enum state "queued / running / success / failure / error / cancelled"
        text lease_token_hash "kira token'inin SHA-256'si"
        timestamptz leased_until "kalp atisi"
    }
    ci_secrets {
        uuid id PK
        uuid repository_id FK
        text name "^[A-Z_][A-Z0-9_]{0,63}$, repo icinde unique"
        bytea ciphertext "AES-256-GCM, HKDF(MFA anahtari)"
        text key_id
    }
    commit_statuses {
        uuid id PK
        uuid repository_id FK
        text sha
        text context "ci/<is> (1-100)"
        enum state "pending / success / failure / error"
    }
```

- `ci_allowed_images` (ADMIN izin listesi) repodan bağımsızdır. `protected_branches.required_status_checks` (text[], ≤ 20) zorunlu bağlamları tutar.
- Silme: repo silinince hepsi cascade; çalıştırma silinince işler, adımlar, log parçaları ve bağlı durumların `ci_job_id`'si (`SetNull`).
- Kiralama `FOR UPDATE SKIP LOCKED` ile (ADR-048 §3 kalıbı); kira token'ının yalnızca özeti saklanır.
- Index'ler: `ci_runs (repository_id, created_at DESC)`, `ci_runs (repository_id, sha)`, `ci_jobs (state, created_at)`, `ci_jobs (run_id, position)` (unique; bir çalıştırmanın işleri aynı `created_at` ile yazıldığından sayfa ve kuyruk `position`'a göre sıralar), `commit_statuses (repository_id, sha, context, created_at DESC)`.

### 2.7 Pages (Faz 15, [ADR-066](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-066))

```mermaid
erDiagram
    repositories ||--o| pages_sites : "site"
    pages_sites ||--o{ pages_builds : "build"
    pages_sites ||--o{ pages_previews : "onizleme"
    pull_requests ||--o| pages_previews : "PR"
    pages_builds |o--o{ pages_previews : "gosterilen build"
    ci_jobs |o--o{ pages_builds : "CI kaynakli"
    pages_sites ||--o{ pages_sessions : "site oturumu"
    sessions ||--o{ pages_sessions : "ana oturum"

    pages_sites {
        uuid id PK
        uuid repository_id FK "unique"
        text label "unique, ^[a-z0-9](-?[a-z0-9])*$, <= 40, '--' yok"
        enum source "branch / ci"
        text branch "kaynak dal"
        text folder "'' = kok; normallestirilmis goreli yol"
        enum visibility "repository / internal"
        bool spa "bulunamayan yol -> index.html"
        bool previews "PR onizlemesi acik"
        uuid live_build_id FK "SetNull"
        timestamptz suspended_at "ADMIN durdurmasi"
        text suspended_reason
    }
    pages_builds {
        uuid id PK
        uuid site_id FK
        text sha "40/64 hex"
        enum source "branch / ci"
        text folder "dal kaynaginda"
        enum state "queued / running / ready / failed / expired"
        text error "Turkce neden, <= 500"
        bigint bytes
        int files
        uuid ci_job_id FK "SetNull"
        timestamptz finished_at
    }
    pages_previews {
        uuid id PK
        uuid site_id FK
        uuid pull_request_id FK "unique"
        int number "PR numarasi (adres icin)"
        text head_sha
        uuid build_id FK "SetNull"
    }
    pages_auth_codes {
        uuid id PK
        text code_hash "SHA-256, unique"
        uuid site_id FK
        uuid user_id FK
        uuid session_id FK "ana oturum, Cascade"
        int preview_number "null = site"
        timestamptz expires_at "60 sn"
        timestamptz used_at
    }
    pages_sessions {
        uuid id PK
        text token_hash "SHA-256, unique"
        uuid site_id FK
        uuid user_id FK
        uuid session_id FK "ana oturum, Cascade"
        timestamptz expires_at "<= 12 saat, ana oturumu asamaz"
    }
```

- Silme: repo kalıcı silinince (purge) hepsi cascade, dosyalar zamanlayıcı ile diskten silinir. Ana oturum silinince/iptal edilince site oturumları ve kodları cascade.
- `pages_builds (site_id, sha, source, folder)` aynı commit'in aynı kaynağı için tekildir (yeniden yayın aynı build'i kullanır). Kiralama `FOR UPDATE SKIP LOCKED`.
- `pages_auth_codes` ve `pages_sessions` yalnızca özet tutar; süresi dolanları zamanlayıcı siler.
- Index'ler: `pages_builds (state, created_at)`, `pages_builds (site_id, created_at DESC)`, `pages_previews (site_id)`, `pages_sessions (session_id)`, `pages_auth_codes (expires_at)`.

### 2.8 Kod araması (Faz 17, [ADR-068](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-068))

```mermaid
erDiagram
    repositories ||--o| code_search_repos : "dizin durumu"
    repositories ||--o{ code_search_files : "dizinlenen dosya"

    code_search_repos {
        uuid repository_id PK "FK cascade"
        text commit_sha "dizinlenen commit, null = hic"
        enum state "queued / running / ready / failed"
        timestamptz queued_at
        timestamptz leased_until
        timestamptz indexed_at
        int files
        bigint bytes
        bool partial "repo siniri asildi"
        text error "<= 500"
    }
    code_search_files {
        uuid repository_id PK "FK cascade"
        text path PK "varsayilan daldaki yol"
        text blob_oid
        text ext "kucuk harf, noktasiz"
        text language "uzantidan"
        int size
        text content "UTF-8 metin"
    }
```

- `pg_trgm` uzantısı migration'da (`tayyar_migrator`) kurulur; PostgreSQL ile gelir ve "trusted" uzantıdır.
- Index'ler: `code_search_files` üzerinde `content gin_trgm_ops` ve `path gin_trgm_ops` (GIN), `(repository_id, language)`; `code_search_repos (state, queued_at)`. Kiralama `FOR UPDATE SKIP LOCKED`.
- Kaynak Git'tir: iki tablonun verisi yedeğe alınmaz (`pg_dump --exclude-table-data`), geri yüklemeden sonra tutarlılık işi dizini baştan kurar.
- Yetki dizinde tutulmaz; her sorguda `repositories` ile birleştirilerek uygulanır.

### 2.9 Bahsetmeler (Faz 19, [ADR-070](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-070))

```mermaid
erDiagram
    users ||--o{ mentions : "bahsedilen"
    repositories ||--o{ mentions : "repo"
    issues |o--o{ mentions : "issue metni"
    pull_requests |o--o{ mentions : "PR metni"

    mentions {
        uuid id PK
        uuid user_id FK "cascade"
        uuid repository_id FK "cascade"
        uuid issue_id FK "null, cascade"
        uuid pull_request_id FK "null, cascade"
        uuid issue_comment_id FK "null, cascade"
        uuid pr_comment_id FK "null, cascade"
        uuid review_id FK "null, cascade"
        uuid review_comment_id FK "null, cascade"
        uuid source_id "metnin kimligi"
        timestamptz created_at
    }
```

- Bir satır = "bu kişiye bu metinde bahsedildiği bildirildi". Metin düzenlenince satırlar silinmez: yalnızca metne yeni giren adlar bildirilir; çıkarılıp geri eklenen ad ikinci kez bildirilmez.
- `UNIQUE (source_id, user_id)`; her FK için index. CHECK'ler: tam bir konu (`issue_id` ya da `pull_request_id`), en fazla bir kaynak (yorum/review/satır yorumu; hiçbiri yoksa konunun gövdesi), issue yorumu yalnızca issue ile, PR yorumu/review/satır yorumu yalnızca PR ile, `source_id = COALESCE(kaynak, konu)`.
- `users.email_mentions` (varsayılan `true`): bahsetme e-postası ayrıca kapatılabilir; zil bildirimi her zaman yazılır. `notifications.type` CHECK'ine `issue.mentioned` ve `pull_request.mentioned` eklendi.
- Metin saklanmaz; bildirim `payload`'ı yalnızca repo, numara, başlık ve yapanı tutar.

### 2.10 Bağımlılık güvenlik uyarıları (Faz 22, [ADR-074](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-074))

```mermaid
erDiagram
    security_advisories ||--o{ security_advisory_packages : "etkilenen paket"
    users |o--o{ advisory_sources : "son yukleyen"
    repositories ||--o{ repository_dependencies : "lock dosyasindaki paket"
    repositories ||--o| dependency_scan_repos : "tarama durumu"
    repositories ||--o{ security_alerts : "uyari"
    users |o--o{ security_alerts : "kapatan"

    security_advisories {
        text ecosystem PK "npm / PyPI"
        text id PK "GHSA-, PYSEC-, MAL-..."
        text_arr aliases "<= 20"
        text summary "<= 500"
        text severity "critical / high / moderate / low / unknown"
        bool malicious
        timestamptz published_at
        timestamptz modified_at
    }
    security_advisory_packages {
        bigint id PK
        text ecosystem
        text advisory_id "FK (ecosystem, advisory_id) cascade"
        text name "normallestirilmis"
        jsonb ranges "SEMVER / ECOSYSTEM olaylari"
        text_arr versions
    }
    advisory_sources {
        text ecosystem PK
        text source "online / upload / cli"
        text etag
        text last_modified
        timestamptz imported_at
        uuid imported_by_id FK "set null"
        int advisory_count
        timestamptz last_attempt_at
        text last_error "<= 500"
    }
    repository_dependencies {
        uuid id PK
        uuid repository_id FK "cascade"
        text manifest_path
        text ecosystem
        text name
        text version
    }
    dependency_scan_repos {
        uuid repository_id PK "FK cascade"
        enum state "queued / running / ready / failed"
        timestamptz queued_at
        timestamptz leased_until
        timestamptz scanned_at
        text commit_sha
        jsonb manifests "yol, ekosistem, paket sayisi, hata"
        text error "<= 500"
    }
    security_alerts {
        uuid id PK
        uuid repository_id FK "cascade"
        text ecosystem
        text advisory_id "FK yok: veri yenilenince uyari kalir"
        text package_name
        text versions "virgulle, en cok 10"
        text fixed_version
        text manifest_path
        text severity
        text state "open / fixed / dismissed"
        text dismissed_reason
        text dismissed_note "<= 500"
        uuid dismissed_by_id FK "restrict"
        timestamptz dismissed_at
        timestamptz fixed_at
    }
```

- Açık verisi kaynaktan yeniden kurulabilir; içe aktarma tek transaction'dır (`pg_try_advisory_xact_lock` ile API ve komut satırı aynı anda çalışmaz): ekosistemin satırları silinir, arşivdeki kayıtlar 1 000'lik gruplarla, grup başına tek JSON parametresiyle (`jsonb_to_recordset`) yazılır (npm arşivi 2026-12'de 233 623 kayıt, ~16 sn, tepe heap ~330 MB), sonunda `advisory_sources` güncellenir. Hata olursa transaction geri alınır, yalnızca `last_attempt_at`/`last_error` yazılır.
- `security_alerts` için `UNIQUE (repository_id, advisory_id, package_name, manifest_path)`; index'ler `(repository_id, state)`, `(ecosystem, state)`. `security_advisory_packages (ecosystem, name)` eşleştirme index'idir.
- CHECK'ler: ekosistem `npm | PyPI`, önem değerleri, durum değerleri, kapatma gerekçesi (`not_used`, `risk_accepted`, `false_positive`, `no_fix`), not ≤ 500; `dismissed` ⇔ gerekçe, kapatan ve zaman dolu (not yalnızca kapatılmışta); `fixed` ⇔ `fixed_at` dolu; metin uzunlukları.
- `security_alerts.advisory_id` bilerek FK değildir: veri yeniden yüklenirken uyarılar ve kapatma kararları kaybolmaz; kayıt artık yoksa özet boş gösterilir, eşleşme olmadığı için uyarı bir sonraki eşleştirmede `fixed` olur.
- `notifications.type` CHECK'ine `repository.security_alert` eklendi (konu repodur; `payload.number` yeni uyarı sayısı, `payload.title` paket adları). Migration `advisory_sources`'a `npm` ve `PyPI` satırlarını ekler.

## 3. Bütünlük ve eşzamanlılık

| Durum | Çözüm |
|---|---|
| PR ve issue numarası atama | `UPDATE repositories SET next_number = next_number + 1 WHERE id = $1 RETURNING next_number - 1`, PR veya issue insert'iyle aynı transaction'da (satır kilidi sırayı garanti eder; numara bir repoda ya PR'a ya issue'ya aittir, Faz 11, ADR-058 §2). |
| Aynı repository'de eşzamanlı merge / ref güncelleme | `pg_advisory_xact_lock(hashtextextended(repository_id::text, 0))` ve Git tarafında `update-ref` için CAS (eski değer kontrolü). |
| Repository oluşturma (DB + disk) | 1) DB kaydı `is_empty=true` ile transaction içinde oluşturulur. 2) `git init --bare` çalıştırılır. 3) Disk adımı başarısız olursa DB kaydı geri alınır. Disk başarılı olup commit başarısız olursa yetim dizin bir temizlik işiyle silinir ([GIT_ENGINE_DESIGN §3](GIT_ENGINE_DESIGN.md#3-storage-düzeni)). |
| Soft delete edilen repository | Dizin `trash/` altına taşınır ve N gün sonra kalıcı silinir (yapılandırılabilir). |
| Audit log değiştirilemezliği | `tayyar_app` rolünün bu tabloda yalnızca `INSERT, SELECT` yetkisi vardır (Faz 2). `BEFORE UPDATE OR DELETE` trigger'ı exception fırlatır; tek istisna mühürleme işinin `chain_hash`/`sealed_at` kolonlarını bir kez doldurmasıdır (ayrı `tayyar_audit_sealer` rolü, Faz 9). |
| Audit hash zinciri | **Insert sırasında hesaplanmaz.** Eşzamanlı insert'lerde "önceki hash" yarışı olur ve tüm yazmalar tek sıraya girer. Bunun yerine zamanlanmış mühürleme işi, `seq` sırasıyla mühürlenmemiş kayıtları tek transaction'da işler: `chain_hash = sha256(önceki chain_hash ‖ kanonik kayıt)`. Son hash periyodik olarak harici WORM depoya yazılır. Doğrulama işi zinciri baştan hesaplar. |
| Audit hedefleri | `target_id`, `repository_id` ve `namespace_id` kolonlarında **FK yoktur**: hedef silinse de kayıt kalır. Yalnızca `actor_id → users` FK'sı vardır (kullanıcılar zaten silinmez). |
| Kullanıcı silme | [ADR-077](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-077): yönetici siler. Kullanıcıyı gösteren `RESTRICT` bir satır yoksa (iz bırakmamış, ör. daveti açılmamış) satır kişisel namespace'iyle birlikte **silinir**, ad ve e-posta serbest kalır. Varsa **anonimleştirilir**: `status = DEACTIVATED`, kullanıcı adı `silinmis-…`, e-posta `…@deleted.invalid`, görünen ad "Silinmiş kullanıcı"; oturumlar ve PAT'ler iptal, SSH key'ler ve MFA silinir. Yazarlık bilgisi (PR, yorum, issue, audit) korunur. Kişisel reposu olan kullanıcı silinmez (önce devir veya silme). |
| Namespace yeniden kullanımı | Silinen projenin veya devre dışı bırakılan kullanıcının `namespaces.path` değeri **serbest bırakılmaz**. Eski klonların remote URL'si başka birinin reposuna yönelmez. |
| Oturum `last_seen_at` | Her istekte değil, en fazla **60 saniyede bir** güncellenir. Okuma ağırlıklı trafikte yazma yükü oluşmaz. |

### 3.1 Yabancı anahtar silme politikası

| İlişki | `ON DELETE` | Gerekçe |
|---|---|---|
| `* → users` (author, actor, granted_by, created_by, merged_by) | `RESTRICT` | İz bırakmış kullanıcı silinmez, anonimleştirilir; bu kısıt "iz var mı" sorusunu yanıtlar ([ADR-077](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-077)) |
| `sessions`, `mfa_factors`, `recovery_codes`, `personal_access_tokens`, `password_reset_tokens`, `ssh_keys` → `users` | `CASCADE` | Yalnızca kullanıcıya ait kimlik verisidir; iz bırakmamış kullanıcı silinince onunla gider (ADR-077). |
| `namespaces → users / projects` | `RESTRICT` | Namespace yolu serbest bırakılmaz |
| `repositories → namespaces` | `RESTRICT` | Repo önce soft delete, ardından purge edilir. Sahiplik devri `namespace_id` günceller. |
| `project_members → projects`, `repository_members → repositories` | `CASCADE` | Üyelik, kaynakla birlikte yok olur (purge sırasında) |
| `protected_branches`, `pull_requests`, `releases → repositories` | `CASCADE` | Yalnızca repo **purge** edildiğinde (30 gün sonra) çalışır. Soft delete'de hiçbir şey silinmez. |
| `pull_request_reviewers`, `pr_comments`, `reviews → pull_requests`, `review_comments → reviews` | `CASCADE` | Aynı gerekçe |
| `review_comments.in_reply_to_id → review_comments` | `SET NULL` | Thread bütünlüğü bozulmaz |

### 3.2 Veritabanı rolleri ([ADR-028](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-028))

| Rol | Yetki | Kullanan |
|---|---|---|
| `postgres` (superuser, `POSTGRES_USER`) | Her şey | Yalnızca container ilk kurulumu ve init script'i. **Uygulama bu rolle bağlanmaz.** |
| `tayyar_migrator` | `public` şemasının sahibi: DDL | `prisma migrate` (`MIGRATION_DATABASE_URL`) |
| `tayyar_app` | Tablolarda `SELECT, INSERT, UPDATE, DELETE`, sequence'larda `USAGE`. `audit_logs` üzerinde yalnızca `INSERT, SELECT`. DDL ve `CREATE` yetkisi yok, `SUPERUSER`/`CREATEROLE`/`CREATEDB` yok. | API (`DATABASE_URL`) |
| ~~`tayyar_audit_sealer`~~ | Faz 9'da ayrı rol yerine `audit_seal()` `SECURITY DEFINER` fonksiyonu (sahibi `tayyar_migrator`); `tayyar_app` yalnızca `EXECUTE` alır, hash'i veritabanı hesaplar ([ADR-049](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-049)) | Mühürleme işi (API zamanlayıcısı) |
| ~~`tayyar_backup`~~ | Faz 9'da yedek `tayyar_migrator` ile alınır (`BACKUP_DATABASE_URL`; `pg_dump` sequence'ları okumalı) ([ADR-050](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-050)) | Yedek komutu |

Yeni tablolarda yetkilerin otomatik verilmesi için `ALTER DEFAULT PRIVILEGES FOR ROLE tayyar_migrator ... GRANT ... TO tayyar_app` kullanılır.

> **Durum (2026-12-03):** Denetimde uygulamanın `POSTGRES_USER` ile, yani **superuser** olarak bağlandığı tespit edilmişti (AR-01). Superuser tüm yetki kısıtlarını ve trigger'ları aşar, SQL injection'da `COPY ... TO PROGRAM` ile komut çalıştırabilir. **Faz 1'de düzeltildi (P1-05):** `tayyar_migrator` / `tayyar_app` rolleri `infrastructure/docker/postgres/init/01-roles.sql` ile oluşturuluyor. `_prisma_migrations` tablosu `tayyar_app`'e kapalı. `tayyar_app` için `statement_timeout = 30s`, `idle_in_transaction_session_timeout = 60s`. Doğrulama: `apps/api/test/db-roles.e2e-spec.ts`.

### 3.3 Sunucu ayarları

- `data_checksums = on`. PostgreSQL 18'de varsayılan olarak açık ve mevcut container'da doğrulandı. Sessiz disk bozulmasını tespit eder.
- `TimeZone = UTC` (doğrulandı).
- Üretimde: `log_min_duration_statement`, `statement_timeout` (uygulama rolü için ör. 30 sn) ve `idle_in_transaction_session_timeout` ayarlanır.

## 4. Index stratejisi (başlangıç)

- Tüm FK kolonları.
- `sessions (token_hash)`, `personal_access_tokens (token_hash)` ve `ssh_keys (fingerprint_sha256)`: unique ve kimlik doğrulamanın sıcak yolu.
- `sessions (user_id) WHERE revoked_at IS NULL`: kullanıcının tüm oturumlarını sonlandırmak için.
- `pull_requests (repository_id, state, updated_at DESC)`: PR listesi.
- `audit_logs (occurred_at DESC)`, `(actor_id, occurred_at DESC)`, `(repository_id, occurred_at DESC)`. Hacim büyürse aylık partitioning değerlendirilir.
- `notifications (user_id, read_at, created_at DESC)`; temizlik işi için `(read_at)`. `notifications.repository_id` ve `pull_request_id` (Faz 6, ADR-042 §11): liste okunurken kullanıcının repoya hâlâ erişimi kontrol edilir; repo purge edilince bildirimler de silinir (`CASCADE`). Türler CHECK ile sabittir, `payload` bir JSON nesnesidir ve gizli veri içermez.

## 5. Migration politikası

1. Şema değişiklikleri yalnızca `prisma migrate dev` ile oluşturulur. **`prisma db push` kullanılmaz.**
2. Üretilen `migration.sql` code review'da okunur. Trigger, grant, `CHECK` ve partial index gibi Prisma'nın ifade edemediği kısımlar aynı migration'a elle eklenir.
   - **Doğrulanan kısıt (2026-12-03):** Prisma 7.10.1'de partial index desteği yok (preview feature olarak da bulunmuyor). Şemada karşılığı olmayan index'ler sonraki `migrate dev`'de **drift olarak algılanıp DROP önerilebilir**.
   - **Kural:** Elle eklenen her nesne için migration'dan sonra `prisma migrate diff --from-migrations … --to-schema …` çalıştırılır ve boş çıktı beklenir. Bu kontrol CI'a eklenir (Faz 2).
   - Drift sorunu çıkarsa partial unique index yerine Prisma'nın ifade edebildiği eşdeğer bir yapı kullanılır. Örneğin aktif kayıtlar için `active_slug` kolonu (soft delete'te `NULL` yapılır) ve üzerinde normal `UNIQUE`; PostgreSQL'de `NULL` değerler unique ihlali saymaz.
3. Üretimde `prisma migrate deploy` çalıştırılır. Geri dönüşü olmayan değişiklikler (kolon silme, tip daraltma) **expand → migrate → contract** adımlarıyla birden fazla sürüme bölünür.
4. Migration'lar idempotent seed'lerden ayrıdır. Seed yalnızca geliştirme ortamında çalışır ve gerçek şirket verisi içermez.

## 6. Faz 2 migration tasarımı

Faz 1'in `users` tablosu (migration `20261203141110_init`) hiç kullanılmadı ve boş. Faz 2 migration'ı (`phase2_auth`) bu tabloyu hedef konvansiyonlara taşır ve kimlik tablolarını ekler. Migration'ı `tayyar_migrator` uygular; uygulama `tayyar_app` ile çalışır ([ADR-028](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-028)).

### 6.1 Adımlar

1. **Enum'lar:** `SystemRole (ADMIN, AUDITOR, PROJECT_MANAGER, USER)`, `UserStatus`, `NamespaceKind`, `SessionState`, `MfaType`, `ResetTokenPurpose`, `AuditActorType`.
2. **`users` dönüştürülür:** Prisma'nın ürettiği `ALTER TABLE` ile `name` kaldırılır, `display_name` ve auth kolonları eklenir, zaman kolonları `timestamptz(6)` olur (tablo boş, veri kaybı yok). `id` UUIDv7'dir (Prisma istemcisi üretir). Üretilen SQL'e dokunulmadı; böylece drift kontrolü Prisma'nın kendi çıktısıyla karşılaştırır.
3. **Yeni tablolar:** `namespaces`, `sessions`, `mfa_factors`, `recovery_codes`, `password_reset_tokens`, `personal_access_tokens`, `audit_logs`. `ssh_keys` Faz 5'te eklenir.
4. **Elle eklenen SQL** (Prisma'nın ifade edemediği):
   - `CHECK (username ~ '^[a-z0-9](?:[a-z0-9-]{1,30})[a-z0-9]$' AND position('--' in username) = 0)`, `CHECK (email = lower(email))`.
   - `namespaces`: `CHECK (path = lower(path))`, `CHECK (kind <> 'USER' OR user_id IS NOT NULL)` (Faz 3'te `project_id` ile genişletilir).
   - `personal_access_tokens`: `CHECK (expires_at <= created_at + interval '366 days')`.
   - `audit_logs`: `REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM tayyar_app`; `BEFORE UPDATE OR DELETE` (satır) ve `BEFORE TRUNCATE` (deyim) trigger'ları exception fırlatır. Faz 9'daki mühürleme istisnası ayrı migration'la eklenir.
5. **Drift kontrolü:** `prisma migrate diff --from-migrations prisma/migrations --to-schema prisma/schema.prisma --exit-code` CI'da çalışır; elle eklenen `CHECK` ve trigger'lar Prisma'nın drift tanımında yer almadığı için boş fark beklenir. Partial index kullanılmaz ([§5](#5-migration-politikası)).

### 6.2 Kısıtlar ve index'ler

| Tablo | Kısıt / index | Neden |
|---|---|---|
| `users` | `UNIQUE(username)`, `UNIQUE(email)`, `CHECK` format | Kanonik ad ([ADR-024](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-024)) |
| `namespaces` | `UNIQUE(path)`, `UNIQUE(user_id)` | Kullanıcı ve proje adları tek ad uzayı ([ADR-025](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-025)) |
| `sessions` | `UNIQUE(token_hash)`, `INDEX(user_id)`, `INDEX(absolute_expires_at)` | Sıcak yol, toplu iptal, temizlik işi |
| `mfa_factors` | `UNIQUE(user_id)` | Kullanıcı başına bir TOTP faktörü |
| `recovery_codes` | `UNIQUE(code_hash)`, `INDEX(user_id)` | Atomik tek kullanım |
| `password_reset_tokens` | `UNIQUE(token_hash)`, `INDEX(user_id)`, `INDEX(expires_at)` | Atomik tek kullanım, temizlik |
| `deploy_targets`, `deploy_link_codes` ([ADR-082](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-082)) | `UNIQUE(token_hash)` / `UNIQUE(code_hash)`, `INDEX(repository_id)`, `INDEX(expires_at)` | Yayın hedefleri ve kurulum kodları: yalnızca SHA-256; `repository_id → repositories` `CASCADE`; son durum CHECK'li (`SUCCESS`/`FAILURE`, üç sabit neden) |
| `device_link_codes` ([ADR-080](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-080)) | `UNIQUE(code_hash)`, `INDEX(user_id)`, `INDEX(expires_at)` | "Bilgisayarını bağla" kodları: yalnızca SHA-256, atomik tek kullanım; `user_id → users` `CASCADE` |
| `personal_access_tokens` | `UNIQUE(token_hash)`, `INDEX(user_id)` | Sıcak yol, toplu iptal |
| `audit_logs` | `PK(seq)`, `UNIQUE(id)`, `INDEX(occurred_at)`, `INDEX(actor_id, occurred_at)`, `INDEX(action, occurred_at)` | Listeleme ve filtreleme |

FK silme politikaları [§3.1](#31-yabancı-anahtar-silme-politikası)'deki gibidir: kimlik tabloları `CASCADE`, `created_by_id` ve `audit_logs.actor_id` `RESTRICT`.

### 6.3 Atomik işlemler

| İşlem | Uygulama |
|---|---|
| Kullanıcı oluşturma | `users` + `namespaces` (aynı `path`) + aktivasyon token'ı + audit kaydı tek transaction'da. `path` çakışırsa (rezerve, var olan kullanıcı/proje) `409`. |
| Token tüketimi (sıfırlama, kurtarma kodu) | `UPDATE … SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()`; etkilenen satır 1 değilse ret. Aynı token iki paralel istekte de yalnızca bir kez geçer. |
| TOTP replay | `UPDATE mfa_factors SET last_used_step = $step WHERE id = $1 AND (last_used_step IS NULL OR last_used_step < $step)`. |
| Askıya alma | `users.status`, tüm `sessions.revoked_at`, tüm `personal_access_tokens.revoked_at` ve audit kaydı tek transaction'da. |
| Başarısız login sayacı | `UPDATE users SET failed_login_count = failed_login_count + 1 … RETURNING failed_login_count` (yarışsız artırım). |

## 6b. Faz 3 migration tasarımı

Migration adları: `phase3_authorization` ve düzeltmesi `phase3_active_slug_not_null`. Kapsam [ADR-038](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-038). `tayyar_migrator` ile çalışır, `tayyar_app` yalnızca satır yetkisi alır.

### 6b.1 Adımlar

1. **Enum'lar:** `ProjectRole (OWNER, MAINTAINER, DEVELOPER, REPORTER)`, `CollaboratorRole (MAINTAINER, DEVELOPER, REPORTER)`. Collaborator `OWNER` olamaz: kişisel reponun sahibi `namespaces.user_id`'dir.
2. **`projects`:** `id`, `name` (1–100), `description` (≤ 1000, varsayılan `''`), `created_by_id → users` (`RESTRICT`), `deleted_at`, `created_at`, `updated_at`. Slug ayrı kolon değildir, `namespaces.path`'tir.
3. **`namespaces`:** `project_id → projects` (`UNIQUE`, `RESTRICT`) eklenir. Faz 2'deki `namespaces_user_kind` kısıtı kaldırılır, yerine §2.2'deki tam kısıt gelir: `namespaces_owner_xor CHECK ((kind = 'USER' AND user_id IS NOT NULL AND project_id IS NULL) OR (kind = 'PROJECT' AND project_id IS NOT NULL AND user_id IS NULL))`.
4. **`project_members`:** PK `(project_id, user_id)`, `role ProjectRole`, `granted_by_id → users`, `created_at`, `updated_at`. `project_id` `CASCADE`, `user_id` `RESTRICT`. Index: `(user_id)`.
5. **`repositories`:** §2.2'deki kolonların tamamı (`namespace_id`, `slug`, `description`, `created_by_id`, `default_branch` = `main`, `next_pr_number` = 1, `size_bytes` = 0, `is_archived`, `is_empty` = true, `pushed_at`, `deleted_at`, zaman damgaları) ve **`active_slug`**. Faz 3'te yalnızca metadata vardır, diskte repo Faz 4'te oluşturulur.
   - **Soft delete'e uygun tekillik:** Prisma partial index ifade edemediği için (§5) `active_slug` kullanılır: aktif kayıtta `slug`'a eşit, silinmiş kayıtta `NULL`. `UNIQUE (namespace_id, active_slug)` Prisma şemasında ifade edilir, drift oluşmaz.
   - `CHECK`'ler: `repositories_slug_format` (`^[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?$`, `.git` ile bitmez, `..` içermez), `repositories_active_slug` (`(deleted_at IS NULL AND active_slug IS NOT DISTINCT FROM slug) OR (deleted_at IS NOT NULL AND active_slug IS NULL)`; `=` yerine `IS NOT DISTINCT FROM`, çünkü `NULL = slug` sonucu `NULL`'dır ve `CHECK` `NULL`'ı reddetmez), `next_pr_number >= 1`, `size_bytes >= 0`, `description` ≤ 1000.
6. **`repository_members`:** PK `(repository_id, user_id)`, `role CollaboratorRole`, `granted_by_id → users`, `created_at`, `updated_at`. `repository_id` `CASCADE`, `user_id` `RESTRICT`. Index: `(user_id)`.
7. **`admin_access_marks`:** yöneticinin başkasının reposuna erişiminin "aynı oturumda aynı repo için günde bir" audit kaydı olarak yazılması için ([SECURITY §4.1](SECURITY_ARCHITECTURE.md#41-model)). PK `(credential_id, repository_id, day)`; `credential_id` oturum veya PAT kimliğidir (FK yok), `day` UTC tarihidir. `INSERT … ON CONFLICT DO NOTHING` satır eklediyse audit yazılır. 2 günden eski işaretler saatlik temizlik işinde silinir. Audit kaydının kendisi `audit_logs`'tadır; bu tablo yalnızca tekrarı engeller.
8. **`CHECK`'ler (proje):** `projects_name_length`, `projects_description_length`.

### 6b.2 Atomik işlemler

| İşlem | Kural |
|---|---|
| Proje oluşturma | `projects` + `namespaces` (kind `PROJECT`, `path` = slug) + ilk `OWNER` üyeliği + audit tek transaction'da. `path` çakışırsa (kullanıcı adı, başka proje, rezerve ad) `409`. |
| Son `OWNER` koruması | Bir `OWNER`'ı çıkarma veya düşürme transaction'ında projenin `OWNER` satırları `SELECT … FOR UPDATE` ile kilitlenir; işlemden sonra en az bir aktif kullanıcıya ait `OWNER` kalmıyorsa `409 last_owner`. Eşzamanlı iki işlemden yalnızca biri geçer (e2e testli). |
| Üyelik değişikliği | Üyelik satırı + audit kaydı aynı transaction'da. |

## 7. Veri saklama

| Veri | Saklama |
|---|---|
| Süresi dolmuş / iptal edilmiş session | 30 gün sonra silinir |
| Kullanılmış parola sıfırlama token'ı | 7 gün sonra silinir |
| Okunmuş bildirim | 180 gün |
| CI log parçaları | 30 gün ([ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060) §12) |
| CI çalıştırmaları (işler, adımlar) | 90 gün; commit durumları çalıştırmayla birlikte değil, repo ile yaşar |
| Audit log | Süresiz (veya şirket politikası). Silme yerine arşivleme yapılır. |
| Soft delete edilmiş repository | 30 gün sonra disk ve DB'den kalıcı silinir (audit kaydı kalır) |
