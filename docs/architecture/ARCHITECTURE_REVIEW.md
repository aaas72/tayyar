# Mimari Denetim Raporu

> **Tarih:** 2026-12-03 · **Denetleyen:** Senior Software Architect / Technical Lead · **Kapsam:** `docs/` altındaki tüm mimari dokümanlar (v1)
> **Sonuç:** 4 kritik, 6 yüksek, 16 orta, 15 düşük önemde bulgu (toplam 41). Bulguların tamamı dokümanlarda düzeltildi veya bilinçli olarak ertelendi. Kod yazılmadı.

## 0. Yöntem

1. **İncelenen dokümanlar:** SYSTEM_ARCHITECTURE, DATABASE_DESIGN, SECURITY_ARCHITECTURE, GIT_ENGINE_DESIGN, DEVELOPMENT_ROADMAP, PHASE_1_IMPLEMENTATION_PLAN, ADR-001…026.
2. **Denetim alanları:** (1) sistem mimarisi, (2) veritabanı, (3) authentication ve RBAC, (4) native Git güvenliği, (5) SSH/HTTPS erişimi, (6) Docker ve ağ izolasyonu, (7) yedekleme ve veri bütünlüğü, (8) faz sıralaması.
3. **Varsayımların gerçek ortamda doğrulanması.** Tahmine dayalı bulgu yazmamak için şu testler yapıldı:

| Test | Sonuç | Etki |
|---|---|---|
| `SELECT rolsuper FROM pg_roles WHERE rolname = current_user` (uygulamanın DB kullanıcısı) | `true`, yani **superuser** | AR-01 (kritik) |
| Yalnızca `internal: true` ağa bağlı container'da `-p 127.0.0.1:5998:5432` | Port **yayınlanmadı** | AR-02 (kritik) |
| `SHOW data_checksums`, `SHOW TimeZone` (PostgreSQL 18.6) | `on`, `UTC` | Ek iş gerekmiyor |
| Git 2.54'te 11 alt komut için `--end-of-options` desteği | Hepsi destekliyor. `log --end-of-options --output=/tmp/x` reddedildi, dosya oluşmadı. | Tasarım doğrulandı |
| `git check-ref-format --branch -evil` | Reddedildi | Tasarım doğrulandı |
| Prisma 7.10.1'de partial index desteği | Yok (preview feature olarak da bulunmuyor) | AR-22 |

---

## 1. Kritik sorunlar

Bu sorunlar düzeltilmeden ilerlemek **güvenlik açığı** veya **uygulanamayan bir tasarım** demektir.

| ID | Alan | Sorun | Etki | Düzeltme |
|---|---|---|---|---|
| **AR-01** | Veritabanı / güvenlik | Uygulama PostgreSQL'e **superuser** olarak bağlanıyor (Faz 1'de doğrulandı). Dokümanlar "en az yetkili rol" diyordu ama rol modeli tanımlı değildi. | Superuser audit trigger'larını ve tüm yetki kısıtlarını aşar. Herhangi bir SQL injection, `COPY … TO PROGRAM` ile sunucuda komut çalıştırmaya dönüşür. "Audit log değiştirilemez" iddiası anlamsızlaşır. | `tayyar_migrator` / `tayyar_app` / (`tayyar_audit_sealer`, `tayyar_backup`) rolleri **Faz 1'de** kurulur. [ADR-028](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-028), [DATABASE_DESIGN §3.2](DATABASE_DESIGN.md#32-veritabanı-rolleri-adr-028), P1-05 |
| **AR-02** | Docker / ağ | Plan, Postgres'i `internal: true` ağa koyup aynı zamanda `127.0.0.1:5440`'ı yayınlamayı öngörüyordu. Docker bunu **desteklemiyor** (test edildi). | P1-05 olduğu gibi uygulansaydı geliştirmede DB erişimi kopardı. Alternatif olarak izolasyondan vazgeçilirdi. | Üretime benzer base compose + `docker-compose.dev.yml` override'ı (`devhost` ağı, yalnızca loopback port). Seçim `COMPOSE_FILE` ile yapılır. [ADR-029](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-029), P1-06 |
| **AR-03** | Sistem / SSH-HTTPS | Hook, SSH key sorgusu ve SSH yetkilendirme uçları (`/internal/*`) public API ile **aynı port** üzerindeydi. Dışa kapalı olmaları yalnızca Nginx path kuralına bağlıydı. `web` container'ı da bu uçlara erişebiliyordu. | Tek bir Nginx yapılandırma hatası, push politikası kararlarını ve key sorgusunu internete açar. | Ayrı `:3101` listener'ı, ayrı `gitint` internal ağı, çağıran başına ayrı token. Public portta bu rotalar **hiç yok**. [ADR-027](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-027) |
| **AR-04** | SSH-HTTPS / sistem | Smart HTTP yolu (`/<ns>/<repo>.git/...`) API'nin global `/api` prefix'i dışında kalıyordu. Nginx'in bu isteği API'ye nasıl ileteceği tanımlı değildi. Dumb HTTP açıkça kapatılmamıştı. | HTTPS Git erişimi tasarlandığı gibi uygulanamazdı. Yanlış bir "statik sunum" çözümü repo dosyalarını yetkisiz açabilirdi. | Nginx yalnızca 3 deseni (`service` doğrulamasıyla) API'nin prefix dışı `/git/*` rotalarına eşler. Diğer `*.git/*` istekleri 404 döner. [ADR-032](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-032) |

### Yüksek önemdeki sorunlar

| ID | Alan | Sorun | Düzeltme |
|---|---|---|---|
| AR-05 | Faz sırası | Faz 2'deki e-posta ile parola sıfırlama, SMTP'ye (Q4, Faz 9) bağımlıydı | Faz 2'de yönetici başlatmalı sıfırlama, e-posta Faz 9'da ([ADR-031](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-031)) |
| AR-06 | Auth | Askıya alınan kullanıcının PAT ve SSH key'lerinin anında geçersiz olması tanımlı değildi. Yalnızca session iptali vardı. | Her PAT/SSH doğrulamasında `status = ACTIVE` kontrolü. `AuthorizedKeysCommand` askıdaki kullanıcıya boş döner ([SECURITY §5.3](SECURITY_ARCHITECTURE.md#53-oturum-session-yönetimi)). |
| AR-07 | SSH | SSH host key'lerinin kalıcılığı tanımlı değildi. Container yeniden oluşturulunca key değişir, kullanıcılar uyarıyı kabul etmeye alışır (MITM). | Kalıcı secret volume, yedekleme, yayınlanan parmak izleri ([SECURITY §5.5](SECURITY_ARCHITECTURE.md#55-ssh-public-key-doğrulaması)) |
| AR-08 | Yedek | Git ve DB yedeği "yakın zamanda" alınacaktı. Snapshot olmadan dizin kopyalamanın bozuk yedek üreteceği dikkate alınmamıştı. | Yazma dondurma + FS snapshot + restore point + uzlaştırma, `rsync` yasağı ([ADR-034](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-034)) |
| AR-09 | Sistem | `RbacModule` (Katman 2), repo sahipliğini çözmek için `RepositoryModule`'e (Katman 3) ihtiyaç duyuyordu: döngüsel bağımlılık. Üyelik tablolarının sahibi de belirsizdi (Project mi, Rbac mi?). | `ResourceContext` deseni ve Rbac'ın üyelik tablolarının tek sahibi olması ([SYSTEM §5.3](SYSTEM_ARCHITECTURE.md#53-modüller-arası-iletişim-kuralları)) |
| AR-10 | Sistem / Docker | Tek health uç noktası DB'ye bağlıydı. Container healthcheck bunu kullanırsa DB kesintisinde API sürekli yeniden başlatılır (kaskad arıza). | `/api/health/live` ve `/api/health/ready` ayrımı (P1-09) |

---

## 2. Düzeltilen mimari kararlar

### 2.1 Alan bazında tüm bulgular

| ID | Önem | Alan | Bulgu | Düzeltildiği yer |
|---|---|---|---|---|
| AR-01…04 | Kritik | – | Bkz. §1 | – |
| AR-05…10 | Yüksek | – | Bkz. §1 | – |
| AR-11 | Orta | DB | Audit hash zinciri insert sırasında hesaplanırsa eşzamanlı yazmalarda yarış oluşur ve tüm yazmalar tek sıraya girer | Mühürleme işi, `seq` kolonu ([DATABASE §3](DATABASE_DESIGN.md#3-bütünlük-ve-eşzamanlılık)) |
| AR-12 | Orta | RBAC | `REPORTER` PR açabiliyordu, ama fork olmadığından kaynak branch'i push edemez: matris tutarsızdı | `pull_request.create` → `DEVELOPER+` ([SECURITY §4.2](SECURITY_ARCHITECTURE.md#42-izin-matrisi-başlangıç)) |
| AR-13 | Orta | Auth | Kurtarma kodları Argon2id ile saklanıyordu: her denemede 10 pahalı hash (DoS) | SHA-256 + en az 80 bit entropi |
| AR-14 | Orta | Sistem | Zamanlanmış iş altyapısı tanımsızdı (session temizliği, purge, bakım) | [ADR-030](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-030) |
| AR-15 | Orta | DB | FK silme politikası "aşağıda" denmiş ama yazılmamıştı. Kullanıcı silme tanımsızdı. | [DATABASE §3.1](DATABASE_DESIGN.md#31-yabancı-anahtar-silme-politikası). Kullanıcılar asla silinmez. |
| AR-16 | Orta | Auth | Next.js SSR üzerinden gelen isteklerde istemci IP'si kayboluyordu (audit ve rate limit web IP'sini görürdü) | Güvenilir proxy listesi + `X-Forwarded-For` iletimi |
| AR-17 | Orta | Auth | Next.js Server Actions ile mutation, ikinci bir CSRF yüzeyi açıyordu | Mutation'lar yalnızca tarayıcı → `/api` |
| AR-18 | Orta | Git | `api` ve `git-ssh` farklı Git sürümü veya UID kullanırsa `safe.directory` hatası ve davranış farkı oluşur | Ortak base image, sabit UID, Git ≥ 2.45 ve yama politikası |
| AR-20 | Orta | Git | `cat-file --batch` satır tabanlıdır; kullanıcı girdisindeki satır sonu ikinci bir istek enjekte edebilir | Yalnızca tam OID yazılır (kural 3a) |
| AR-21 | Orta | Docker | Disk dolması tüm push'ları yarıda keser, izleme yoktu | Doluluk alarmları, pre-receive boş alan eşiği |
| AR-22 | Orta | DB | Prisma 7.10.1 partial index desteklemiyor (doğrulandı). Elle eklenen index'ler drift olarak DROP edilebilir. | `migrate diff` CI kontrolü, `active_slug` alternatifi ([DATABASE §5](DATABASE_DESIGN.md#5-migration-politikası)) |
| AR-36 | Orta | Git | Web merge'leri hook çalıştırmaz, bu yüzden post-receive yan etkileri (audit, event) kaçırılıyordu | Ortak "push tamamlandı" fonksiyonu |
| AR-37 | Orta | DB / güvenlik | Silinen projenin adı yeniden kullanılırsa eski klonların remote'u başka birinin reposuna gider | `namespaces.path` serbest bırakılmaz |
| AR-39 | Orta | Audit | `git.push` DB transaction'ı değildir. "Aynı transaction" kuralı push için uygulanamıyordu. | `git.push.attempted` + post-receive + uzlaştırma |
| AR-40 | Orta | Docker | Docker socket mount'u ve image sabitleme belirsizdi | Socket yasağı, digest ile sabitleme |
| AR-41 | Orta | DB | `prisma migrate dev` shadow DB oluşturmak ister. En az yetkili migrator rolüyle (`CREATEDB` yok) çalışmaz. | Ayrı shadow DB (P1-05) |
| AR-19 | Düşük | SSH | `git-upload-archive` gereksiz saldırı yüzeyiydi | [ADR-033](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-033) |
| AR-23 | Düşük | SSH | `AcceptEnv GIT_PROTOCOL` yoktu (protokol v2 çalışmaz, yavaş v0'a düşer) | sshd_config |
| AR-25 | Düşük | Faz sırası | Reviewer ataması (Faz 6) bildirimsiz kalıyordu (bildirimler Faz 9'da) | Temel uygulama içi bildirim Faz 6'ya alındı |
| AR-26 | Düşük | Faz sırası | Kullanıcı oluşturma (Faz 2) ve devir (Faz 4) yönetim arayüzü olmadan kalıyordu (panel Faz 9'da) | API'ler ve minimal ekran ilgili fazda, panel Faz 9'da birleştirilir |
| AR-27 | Düşük | Docker | Internal ağlardan SMTP'ye çıkış yolu yoktu | Ayrı `egress-smtp` ağı / relay (Faz 9) |
| AR-29 | Düşük | DB | `last_seen_at` her istekte yazılıyordu | 60 sn kısıtlama |
| AR-30 | Düşük | Auth | Hesap kilitleme başkasının hesabını kilitlemek için kullanılabilir (DoS) | Kademeli gecikme, kalıcı kilit yok |
| AR-31 | Düşük | DB | Audit hedeflerinde FK vardı, aktör adı değişince okunmuyordu | Hedeflerde FK yok, `actor_username` kopyası |
| AR-32 | Düşük | Auth | MFA cihazı ve kodları kaybolursa ne yapılacağı tanımsızdı | Yönetici sıfırlama prosedürü |
| AR-33 | Düşük | HTTPS | Basic auth kullanıcı adı ile token sahibinin uyuşmaması, log'da `Authorization` | 401 + log kuralı |
| AR-34 | Düşük | Secret | Secret envanteri eksikti (hook HMAC, iç token'lar, host key, migrator URL) | [SECURITY §10](SECURITY_ARCHITECTURE.md#10-secret-yönetimi) |
| AR-35 | Düşük | Sistem | Deploy/yeniden başlatmada aktif push'lar kesiliyordu | 60 sn graceful shutdown |
| AR-38 | Düşük | Faz sırası | Faz 4 dosya tarayıcısı push olmadan (Faz 5) test edilemiyordu | Test fixture repoları |
| AR-24 | Düşük | Sistem | Kullanıcı, proje ve repo adlarının değiştirilmesi tanımsızdı (remote URL'ler, yönlendirme) | Faz 2–8'de adlar değiştirilemez, yeniden adlandırma ertelendi (§3) |
| AR-28 | Düşük | Sistem | "Aramada göremez" deniyordu ama hiçbir fazda arama özelliği yoktu | Global arama ertelendi (§3). Faz 4'te yalnızca erişilebilir repo listesi filtrelenir. |

### 2.2 Karar değişiklikleri (ADR)

| ADR | Değişiklik | Durum |
|---|---|---|
| [ADR-027](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-027) | İç API ayrı port (`:3101`) ve ağda (`gitint`) | **Yeni**, Accepted |
| [ADR-028](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-028) | En az yetkili DB rolleri, Faz 1'de | **Yeni**, Accepted |
| [ADR-029](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-029) | Compose base + dev override | **Yeni**, Accepted |
| [ADR-030](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-030) | Zamanlanmış işler: `@nestjs/schedule` + advisory lock | **Yeni**, Proposed |
| [ADR-031](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-031) | Faz 2'de yönetici başlatmalı parola sıfırlama | **Yeni**, Proposed |
| [ADR-032](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-032) | Smart HTTP → `/git/*` eşlemesi, dumb HTTP yok | **Yeni**, Accepted |
| [ADR-033](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-033) | `git-upload-archive` kapalı | **Yeni**, Proposed |
| [ADR-034](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-034) | Tutarlı yedek prosedürü | **Yeni**, Proposed |
| ADR-007, 010, 012, 013 | Revizyon notları eklendi (secret dosyaları, port yayını, `/git` eşlemesi, SSH host key / protokol v2 / ortak image) | Güncellendi |

### 2.3 Değişmeyen ve doğrulanan kararlar

Monorepo + modular monolith, native Git CLI, Prisma 7.10 stable, sunucu tarafı session, UUID'den türetilen disk yolu, pre-receive ile branch protection, `merge-tree --write-tree` + CAS, kişisel/proje namespace'leri, tüm repoların private olması ve yönetici görünürlüğü. Denetimde bu kararlara karşı bir sorun bulunmadı. `--end-of-options` ve `check-ref-format` davranışı gerçek Git ile doğrulandı.

---

## 3. Ertelenmesi gereken özellikler

Bu özellikler bilinçli olarak kapsam dışıdır. Her biri eklenmeden önce ADR ve onay gerektirir.

| Özellik | Neden ertelendi | En erken |
|---|---|---|
| Kullanıcı/proje/repo **yeniden adlandırma** ve eski URL yönlendirmesi (`namespace_redirects`) | Remote URL'leri, namespace yeniden kullanımı ve yönlendirme zincirleri karmaşık. Sahiplik devri ad değiştirmeden yapılabiliyor. | Faz 9 sonrası |
| **Global arama** (kod, repo, kullanıcı) | Yetki filtreli arama ayrı bir indeksleme tasarımı gerektirir. Faz 4'te yalnızca erişilebilir repo listesinde filtreleme var. | Faz 10 sonrası |
| **Fork** akışı | Tüm repolar private, collaborator modeli yeterli. Fork, PR ve RBAC tasarımını ikiye katlar. | Talep olursa |
| **Git LFS** | Q6 cevaplanmadı. Ayrı storage ve transport gerektirir. | Q6'ya bağlı |
| **E-posta bildirimleri** ve **self-servis parola sıfırlama** | SMTP (Q4) | Faz 9 |
| **LDAP/AD/SSO** | Q2 cevaplanmadı. AuthModule soyutlaması buna açık tasarlanır. | Q2'ye bağlı |
| **Rebase merge**, commit **imza doğrulama** (GPG/SSH signing) | `git replay` deneysel. İmza doğrulama için anahtar yönetimi gerekir. | Faz 8 sonrası |
| **Webhook'lar**, CI/CD runner entegrasyonu, commit status API | Kapsam dışı (Bölüm 1) | Talep olursa |
| **Fine-grained PAT** (repo bazlı token) | Scope'lu PAT yeterli | Faz 9 sonrası |
| **Redis** ve **çoklu API instance'ı** / HA | Tek sunucu hedefi ([ADR-019](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-019)) | Ölçülmüş ihtiyaç olursa |
| Ham içerik için **ayrı origin** | Faz 4'te `nosniff` + `sandbox` CSP yeterli | Faz 10 |
| Audit log **hash zinciri / WORM dışa aktarma** | Faz 2'de INSERT-only yetki yeterli koruma sağlıyor | Faz 9 |
| Audit log **partitioning** | Hacim ölçülmeden gereksiz | Hacme bağlı |
| Repo/kullanıcı **disk kotası** | Önce izleme ve uyarı. Kota politikası şirket kararı gerektirir. | Faz 9 |
| Wiki, issue tracker | Kapsam dışı | – |

---

## 4. Faz 1 için kesin teknik gereksinimler

Bu liste Faz 1'in **bağlayıcı** tanımıdır. İş kalemlerine bölünmüş hali: [PHASE_1_IMPLEMENTATION_PLAN §4](../development/PHASE_1_IMPLEMENTATION_PLAN.md#4-kalan-işler-onay-sonrası).

### 4.1 Çalışma ortamı ve sürümler
- R1. Node.js ≥ 24 (`engines`, `engine-strict`), pnpm `12.4.1` (`packageManager`).
- R2. PostgreSQL `18-alpine` (image digest ile sabit), `data_checksums=on`, `TimeZone=UTC`.
- R3. Prisma `7.10.1` sabit (`prisma`, `@prisma/client`, `@prisma/adapter-pg`). 8.x RC kullanılmaz.
- R4. Next.js `16.4.x`, NestJS `12.x`, TypeScript strict, API ESM.

### 4.2 Repo yapısı
- R5. `apps/web`, `apps/api`, `packages/shared` (`@tayyar/shared`, zod), `infrastructure/docker`, `infrastructure/nginx`, `docs/`, `scripts/`.
- R6. API çekirdeği `src/core/{config,prisma,health}`, domain modülleri için `src/modules/`.
- R7. Kök `AGENTS.md` / `CLAUDE.md`: yeni işte `docs/` okunmasını zorunlu kılar.

### 4.3 Veritabanı
- R8. Roller: `tayyar_migrator` (şema sahibi, DDL), `tayyar_app` (yalnızca DML, `SUPERUSER/CREATEDB/CREATEROLE` yok). `REVOKE CREATE ON SCHEMA public FROM PUBLIC`. `ALTER DEFAULT PRIVILEGES`.
- R9. API `DATABASE_URL` → `tayyar_app`. Prisma CLI `MIGRATION_DATABASE_URL` → `tayyar_migrator`. Ayrı shadow DB.
- R10. Superuser parolası yalnızca `.env`'de tutulur, uygulama tarafından kullanılmaz.

### 4.4 Container ve ağ
- R11. `docker-compose.yml`: `edge`, `app` (internal), `data` (internal) ağları. Postgres yalnızca `data`'da ve **port yayını yok**.
- R12. `docker-compose.dev.yml`: Postgres için `devhost` ağı ve yalnızca `127.0.0.1:5440`. `.env` → `COMPOSE_FILE`.
- R13. `full` profili: nginx (`127.0.0.1:8080`) + web + api + postgres. web, `data` ağında değildir.
- R14. Dockerfile'lar: multi-stage, digest ile sabit base, non-root UID `10001`, `read_only` uyumlu, yalnızca üretim bağımlılıkları. Docker socket mount'u yok.
- R15. Nginx: `/` → web, `/api/` → `api:3001`, `/internal/` → 404, `*.git/*` → 404 (Faz 5'e kadar), güvenlik header'ları, `server_tokens off`, log'da `Authorization` yok.

### 4.5 API
- R16. Env doğrulama (zod), hatada değeri göstermeden açık mesajla süreç durur. Secret'lar için `X_FILE` desteği.
- R17. `GET /api/health/live` (DB'siz), `GET /api/health/ready` (DB), `GET /api/health` = ready. Container healthcheck `live`'ı kullanır.
- R18. API `127.0.0.1` (geliştirme) / container ağı (full) üzerinde dinler. Global prefix `/api`.

### 4.6 Web
- R19. `next dev --hostname 127.0.0.1`. Tarayıcı yalnızca same-origin `/api` kullanır.
- R20. Vitest + Testing Library ile bileşen testleri.

### 4.7 Kalite ve güvenlik otomasyonu
- R21. `scripts/check-forbidden-apis.mjs`: `exec*`, `shell: true`, `$queryRawUnsafe`, `$executeRawUnsafe` yasağı. `pnpm lint`'in parçasıdır.
- R22. GitHub Actions CI: frozen lockfile → lint → typecheck → unit → e2e (Postgres + rol script'i) → build → docker build. Ayrıca gitleaks. Action'lar SHA ile sabit, `permissions: contents: read`.
- R23. Yeni bağımlılıklar yalnızca şunlardır: `zod` (runtime), web test araçları (dev). Başka bağımlılık ADR veya gerekçe gerektirir.

---

## 5. Faz 1 tamamlanma kriterleri

Faz 1 ancak aşağıdakilerin **tamamı** doğrulanıp raporlandığında tamamlanmış sayılır. Her kriterin bir doğrulama yöntemi vardır. "Çalışıyor gibi görünüyor" kabul edilmez.

| # | Kriter | Doğrulama |
|---|---|---|
| C1 | Temiz bir klonda `cp .env.example .env` (yer tutucular doldurularak) → `pnpm install && pnpm db:up && pnpm db:migrate && pnpm dev` çalışır | Ayrı bir dizine taze klonla manuel test |
| C2 | `pnpm lint && pnpm test && pnpm test:e2e && pnpm build` hatasız. Web testleri dahil. | Komut çıktısı rapora eklenir |
| C3 | `live` her zaman 200. `ready` DB açıkken 200, DB durdurulunca 503. Bu hem API'de doğrudan, hem Next.js üzerinden (dev), hem Nginx üzerinden (`full`) geçerli. | `curl` çıktıları + e2e testi |
| C4 | API `tayyar_app` ile bağlanır: `current_user = tayyar_app`, `rolsuper = false`. `tayyar_app` ile `CREATE TABLE` / `DROP TABLE` reddedilir. Migration `tayyar_migrator` ile uygulanır. | e2e testi |
| C5 | Geliştirmede Postgres host'ta **yalnızca** `127.0.0.1:5440` dinler. Override olmadan host portu yoktur. | `lsof`, `docker compose -f docker-compose.yml config` |
| C6 | `full` profilinde web ve nginx container'larından `postgres:5432`'ye TCP bağlantısı **başarısız** olur. api'den başarılı olur. | `docker compose exec … nc -z` |
| C7 | Nginx: `/internal/x` → 404, `/a/b.git/info/refs` → 404. `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options` header'ları mevcut. | `curl -i` |
| C8 | Eksik `DATABASE_URL` ile API sıfırdan farklı kodla çıkar ve mesajda değişken adı olur ama değer olmaz. `DATABASE_URL_FILE` ile başlar. | Unit + manuel |
| C9 | `check-forbidden-apis` ihlal fixture'ında başarısız, kod tabanında başarılı | Unit/CI |
| C10 | Container'lar root olarak çalışmaz (`id -u` ≠ 0) | `docker compose exec api id -u` |
| C11 | CI, `main`'e açılan PR'da yeşil. gitleaks temiz. | GitHub Actions çalıştırması |
| C12 | Repoda gerçek secret yok, `.env.example` yalnızca yer tutucu içerir | gitleaks + elle kontrol |
| C13 | Faz 1 raporu yazılmış: değişen dosyalar, test çıktıları, kalan işler | `docs/development/` |

---

## 6. Onay bekleyen konular

| # | Konu | Öneri |
|---|---|---|
| D1–D6 | [PHASE_1 planı §7](../development/PHASE_1_IMPLEMENTATION_PLAN.md#7-onay-gereken-kararlar) kararları | Önerilen şekilde kabul |
| Q1a | Şirket sahibi `ADMIN` mi `AUDITOR` mı? Ekip projesini kim açabilir? | `AUDITOR`. Proje açma: herkes. |
| Q7 | SSH portu 22 mi 2222 mi? | 22 (sunucu yönetim SSH'ı başka porta taşınır), Faz 5'ten önce |
| Q8 | RPO / RTO | RPO ≤ 1 saat, RTO ≤ 4 saat |
| ADR | Proposed durumdaki ADR'ler: 011–016, 018, 020, 021, 023, 024, 030, 031, 033, 034 (022 Faz 1 onayıyla Accepted) | Faz 2 öncesi toplu gözden geçirme |
