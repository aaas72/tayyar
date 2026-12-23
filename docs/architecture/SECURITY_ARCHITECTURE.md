# Güvenlik Mimarisi

> **Durum:** Taslak v2 (mimari denetim sonrası, [ARCHITECTURE_REVIEW](ARCHITECTURE_REVIEW.md)) · **Tarih:** 2026-12-03
> İlgili: [SYSTEM_ARCHITECTURE](SYSTEM_ARCHITECTURE.md) · [GIT_ENGINE_DESIGN](GIT_ENGINE_DESIGN.md) · [DATABASE_DESIGN](DATABASE_DESIGN.md)

Platform şirketin kaynak kodunu barındırır, dolayısıyla en değerli varlık **kaynak kodun gizliliği ve bütünlüğüdür**. Bu doküman güven sınırlarını, tehditleri ve her güvenlik ilkesinin somut uygulamasını tanımlar. Burada "faz" sütunu kontrolün hangi fazda devreye gireceğini gösterir. Henüz uygulanmamış bir kontrol "var" kabul edilmez.

---

## 1. Güvenlik hedefleri

1. **Gizlilik:** Kullanıcı yalnızca yetkili olduğu repository'nin içeriğini görebilir, clone/fetch edebilir.
2. **Bütünlük:** Protected branch'ler kurallar dışında değiştirilemez. Kimin neyi değiştirdiği izlenebilir.
3. **Kimlik güvenilirliği:** Hesap ele geçirmeye karşı Argon2id, MFA, oturum güvenliği ve rate limit kullanılır.
4. **İzlenebilirlik:** Güvenlik açısından anlamlı her eylem değiştirilemez Audit Log'a yazılır.
5. **Dayanıklılık:** Şifreli ve bağımsız yedekten geri dönülebilir. Geri dönüş düzenli olarak test edilir.

## 2. Güven sınırları

```mermaid
flowchart LR
    subgraph untrusted["Güvenilmeyen bölge"]
        browser["Tarayıcı"]
        gitc["git istemcisi"]
    end

    subgraph dmz["TB1: Kenar (edge)"]
        nginx["Nginx<br/>TLS, boyut ve rate limit"]
        sshd["sshd<br/>yalnızca public key,<br/>forced command"]
    end

    subgraph appz["TB2: Uygulama (internal ağ)"]
        web["Next.js"]
        api["NestJS<br/>AuthN, AuthZ, doğrulama"]
        hooks["Git hook'ları<br/>pre/post-receive"]
    end

    subgraph dataz["TB3: Veri (internal ağ)"]
        pg[("PostgreSQL")]
        repos[("Bare repo'lar")]
        secrets[("Secret dosyaları")]
    end

    browser -->|HTTPS| nginx
    gitc -->|HTTPS| nginx
    gitc -->|SSH| sshd
    nginx --> web
    nginx --> api
    web --> api
    sshd -->|"iç API (servis token'ı)"| api
    sshd -->|"git-*-pack (yetki sonrası)"| repos
    hooks -->|"hook token'ı"| api
    api --> pg
    api --> repos
    api -.->|okuma| secrets
```

| Sınır | Geçerken yapılan kontroller |
|---|---|
| İnternet/VPN → TB1 | TLS 1.2+ (tercihen 1.3), HSTS, istek boyutu ve hız sınırı, SSH'da yalnızca public key |
| TB1 → TB2 | İç ağ, `X-Forwarded-*` yalnızca Nginx'ten kabul edilir (trusted proxy). git-ssh → api çağrıları ayrı bir servis token'ı ile yapılır. |
| TB2 içi | Her istekte AuthN ve AuthZ, şema doğrulama (zod), parametreli SQL, shell'siz Git |
| TB2 → TB3 | En az yetkili DB rolü. Repo dizinleri yalnızca `git` kullanıcısına ait ve `0700`. Secret'lar dosya olarak salt okunur. |

## 3. Tehdit modeli (STRIDE özeti)

| # | Tehdit | Örnek | Kontroller |
|---|---|---|---|
| T1 | **S**poofing | Çalınan parola ile giriş | Argon2id, MFA/TOTP, login rate limit, kademeli kilitleme, yeni cihaz/oturum audit'i |
| T2 | **S**poofing | Çalınan PAT ile clone | Zorunlu son kullanma tarihi, scope, prefix ile secret-scanning uyumu, `last_used` izleme, anında iptal |
| T3 | **T**ampering | Protected branch'e force push | pre-receive hook ile backend kuralı. Hook dizini kullanıcı tarafından değiştirilemez. |
| T4 | **T**ampering | Git argüman/shell enjeksiyonu (`--upload-pack=...`, `; rm`) | `spawn` + argüman dizisi, alt komut allowlist'i, `--end-of-options`, ref/sha/path doğrulama ([GIT_ENGINE_DESIGN §4–5](GIT_ENGINE_DESIGN.md#4-gitrunner-güvenli-komut-çalıştırma)) |
| T5 | **T**ampering | SQL injection | Prisma parametreli sorgular. `$queryRawUnsafe` yasağı lint kuralı ile denetlenir. |
| T6 | **R**epudiation | "O push'u ben yapmadım" | Audit Log: aktör, kimlik doğrulama yöntemi (session/PAT/SSH key fingerprint), IP, ref değişiklikleri; hash zinciri |
| T7 | **I**nformation disclosure | Yetkisiz repo içeriği görme (IDOR) | Her uç noktada kaynak bazlı yetki. Var olmayan ve yetkisiz kaynaklar için aynı yanıt (404) verilir. |
| T8 | **I**nformation disclosure | Repo içindeki HTML/SVG dosyası ile XSS | Ham içerik `text/plain` + `nosniff` + `Content-Disposition` ile sunulur, ayrı origin düşünülür ([ADR-020](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-020)). Markdown sanitize edilir, CSP uygulanır. |
| T9 | **I**nformation disclosure | Path traversal ile başka repo'ya erişim | Disk yolu kullanıcı girdisinden değil **repository UUID'sinden** türetilir ([ADR-014](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-014)) |
| T10 | **D**enial of service | Dev push, zip-bomb, pahalı diff | `client_max_body_size`, `receive.maxInputSize`, zaman aşımları, çıktı boyutu limitleri, eşzamanlı Git süreç limiti |
| T11 | **D**enial of service | Login brute force | IP ve hesap bazlı rate limit, kademeli gecikme |
| T12 | **E**levation of privilege | SSH ile shell elde etme | `ForceCommand` / `command=` + `restrict` (no-pty, no-port-forwarding, no-agent, no-X11). Login shell `nologin`. |
| T13 | **E**levation of privilege | Kendi rolünü yükseltme | Üyelik değişikliği izinleri: bir kullanıcı kendisinden yüksek rol veremez. Son OWNER kaldırılamaz. |
| T14 | **E**levation of privilege | Hook ortamını kötüye kullanma | Hook token'ı kısa ömürlü, repo ve kullanıcıya bağlı. Hook'lar yalnızca platformun yönettiği salt okunur dizinden çalışır (`core.hooksPath`). |
| T16 | **E**levation of privilege | CI işinde çalışan kullanıcı kodu (Claude'un yazdığı bir betik, kötü niyetli bir bağımlılık) host'a, veritabanına veya iç API'ye ulaşır | İş kullan-at konteynerde: root olmayan kullanıcı, `cap_drop: ALL`, `no-new-privileges`, seccomp, CPU/bellek/süreç/süre sınırı; Docker soketi, host dizini ve platform volume'u bağlanmaz; yalnızca `ci-jobs` ağı, güvenlik duvarı özel ağlara çıkışı keser; yalnızca ADMIN'in izinli imajları; `api`'de Docker yok, soket yalnızca `runner`'da. Kalan risk (konteyner kaçışı → host root) ADR-060 §6'da kabul edildi; ayrı VM/gVisor seçeneği INSTALL'da |
| T17 | **I**nformation disclosure | CI secret'ı log'a veya yanlış işe sızar | Secret'lar yalnızca yazılır, şifreli saklanır, yalnızca kiralanan işe iç ağdan gider; log'da maskelenir (kaza önleyici, sınır değil); audit'te değer yok ([ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060) §8) |
| T18 | **E**levation of privilege / **I**nformation disclosure | Pages ile yayınlanan sitenin JS'i oturum çerezini kullanarak API'yi çağırır, başka bir gizli siteyi okur veya önizleme yoluyla incelenmemiş içeriği yetkisizlere gösterir | Her site ve önizleme ayrı ana bilgisayar adında (`<etiket>.<PAGES_DOMAIN>`); uygulama origin'inde site sunulmaz; `__Host-` oturum çerezi siteye gitmez; CSRF `Origin` + token ile; site girişi tek kullanımlık kod + site adına bağlı `__Host-tayyar_pages` çerezi, ana oturuma bağlı ve her istekte yetki kontrolü; önizlemeler yalnızca repo erişimi olanlara ([ADR-066](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-066)) |
| T15 | **I**nformation disclosure | `ADMIN`/`AUDITOR` hesabının ele geçirilmesi: tüm repolar okunabilir | Bu roller için MFA zorunludur, oturum süreleri kısadır (idle 1 saat, mutlak 12 saat). Başkasının reposuna yapılan her erişim audit'e yazılır. Admin'in toplu clone yapması alarm üretir. |

## 4. Yetkilendirme (RBAC)

### 4.1 Model

**Temel kural:** Tüm repository'ler private'tır. Public repo ya da "tüm şirkete açık" repo yoktur ([ADR-025](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-025)). Bir kullanıcı bir repoyu yalnızca şu durumlarda görür:
1. Reponun sahibiyse (kişisel repo),
2. Repoya collaborator olarak eklenmişse,
3. Repo bir projedeyse ve o projenin üyesiyse,
4. Sistem rolü `ADMIN` veya `AUDITOR` ise (tüm repolar, [ADR-026](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-026)).

Bunların dışında kalan kullanıcı, repoyu listelerde, aramada ve URL'de **göremez**. Repo var olmasına rağmen yanıt `404` olur.

**Kod araması ([ADR-068](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-068)):** Repo içi arama ve "dosyaya git" `repository.read` ister (göremeyen için `404`). Genel arama ("tüm repolarım") yalnızca kullanıcının üyeliklerini kapsar: kişisel repoları, üyesi olduğu projelerin repoları, katkıcısı olduğu repolar. ADMIN/AUDITOR'ın sistem çapındaki okuma yetkisi genel aramaya katılmaz. Yetki dizinde kopyalanmaz, her sorguda veritabanında uygulanır; silinen repolar ve silinen projelerin repoları hiçbir zaman çıkmaz. Arama terimi yalnızca parametre olarak SQL'e geçer (`LIKE` için kaçışlanır), hiçbir komuta geçmez; sorgu 5 sn zaman sınırı altındadır. Arama terimleri audit'e ve uygulama günlüğüne yazılmaz (parola veya anahtar içerebilir). `.env` ve anahtar dosyaları dizine alınmaz.

**Kod önerileri ([ADR-072](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-072)):** Öneriyi uygulamak `repository.push` ister (okuyamayan `404`, okuyup yazamayan `403`); commit tarayıcıdan düzenlemeyle aynı yoldan yazılır: dal koruması (korunan dala doğrudan yazma kuralı), secret taraması (bulguda `422 secret_detected`, değer yanıtta ve audit'te yok), yazma dondurması, `expectedHeadOid` ile CAS. Satırlar öneri yazıldıktan sonra değiştiyse öneri uygulanmaz (`409 suggestion_outdated`). Öneri içeriği arayüzde yalnızca metin olarak gösterilir. Audit kaydında yollar, sayı ve commit var; öneri içeriği yok.

**Kod sahipleri ([ADR-073](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-073)):** CODEOWNERS her zaman PR'ın **hedef dalından** okunur; PR kendi değişikliğiyle kuralı gevşetemez. Sahip yalnızca bu depoda `review.approve` yetkisi olan etkin kullanıcıdır; dosyada adı geçen ama yetkisi olmayan kişi inceleyen olarak eklenmez, onayı sayılmaz ve dosya görünümünde uyarı olarak gösterilir. Yazar kendi onayını veremez; dosyanın yazar dışında sahibi yoksa o dosya için sahip onayı aranmaz. Onay sayımı dal korumasının kurallarını izler (eski onayı düşürme dahil). Değişen dosya sayısı 3.000'i aşarsa denetim yapılamaz ve merge engellenir (açık kalmaz). Dosya en çok 64 KiB / 2.000 satır okunur. İki okuma ucu `repository.read` ister (okuyamayan `404`). Audit kaydında inceleyen adları ve PR numarası var; dosya içeriği yok. Kullanıcı adları ve yollar arayüzde yalnızca metin olarak gösterilir.

**Bağımlılık güvenlik uyarıları ([ADR-074](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-074)):** Paket listeleri şirket bilgisidir ve dışarı gönderilmez: eşleştirme yerel veritabanında yapılır, OSV API'sine sorgu atılmaz. Çevrimiçi güncelleme varsayılan kapalıdır; açıkken yalnızca `ADVISORY_SOURCE_URL` altındaki `npm/all.zip` ve `PyPI/all.zip` GET ile indirilir (çerez, kimlik bilgisi, repo ya da paket bilgisi yok; `http(s)` dışı adres yapılandırmada reddedilir; en çok 2 GiB). Arşivler kendi zip okuyucumuzla diske açılmadan okunur: girdi sayısı (500 000), girdi başına (1 MiB) ve toplam (4 GiB) açılmış boyut, sıkıştırma oranı (1 000) ve merkezi dizin boyutu sınırlıdır; şifreli girdiler ve `stored`/`deflate` dışı yöntemler reddedilir; CRC denetlenir. Yükleme yalnızca ADMIN'e açıktır, ham gövde olarak 512 MiB'a kadar (Nginx'te yalnızca bu uç için) özel izinli geçici dosyaya yazılır ve işten sonra silinir. Lock dosyası ayrıştırıcıları YAML/TOML kütüphanesi kullanmaz, doğrusal zamanlıdır, derin iç içe yapıda yığın taşmaz, dosya başına 20 MiB ve 50 000 paketle sınırlıdır; bozuk dosya atlanır ve nedeni gösterilir. Uyarıları görmek `repository.read` (okuyamayan `404`), kapatma ve yeniden açma `security_alert.manage` (BAKIMCI+; arşivlenmiş repoda kapalı). Bildirim yalnızca bu izni olan etkin kullanıcılara gider. Audit: `security_advisories.imported` (ekosistem, kaynak, sayılar), `security_alert.dismissed`/`reopened` (repo, açık kimliği, paket, gerekçe); kapatma notu audit'e yazılmaz. Paket adı, özet ve not arayüzde yalnızca metin olarak gösterilir; osv.dev bağlantısı yalnızca kimlik biçimindeki değerlere verilir.

**Bildirim alıcıları:** Repoya bağlı her bildirim (issue, PR, CI, bahsetme, güvenlik uyarısı) yalnızca o an etkin olan ve repoyu hâlâ okuyabilen kullanıcıya yazılır; e-posta kopyası da aynı süzgeçten geçer. Erişimi kaldırılan bir yazar, reviewer, yorumcu ya da push yapan kişi başlığı bile almaz. PR ve CI bildirimlerinde bu süzgeç `NotificationWriter` içinde, çağıranlardan bağımsız uygulanır.

**Bahsetmeler ([ADR-070](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-070)):** Bir metinde adı geçen kullanıcıya yalnızca konuyu okuyabiliyorsa bildirim gider; erişimi olmayan, askıdaki veya olmayan bir ad sessizce atlanır, yazana hata dönmez (varlık sızdırmaz). Bir metin en fazla 50 farklı ad içerebilir (`422 too_many_mentions`, toplu bildirim/e-posta bombasına karşı). Kod blokları, satır içi kod, bağlantılar ve e-posta adresleri ad sayılmaz. Bildirim ve e-posta metni taşımaz; yalnızca başlık ve bağlantı. `@` önerileri `repository.read` ister (göremeyen için `404`), yalnızca repoda rolü olan kişileri (sahip, katkıcılar, proje üyeleri) en fazla 8 sonuçla döndürür; ADMIN/AUDITOR'ın sistem çapındaki okuma yetkisi öneri listesine katılmaz. Web, `@ad`'ı yalnızca sunucunun var olan kullanıcı olarak döndürdüğü adlar için ve yalnızca metin düğümlerinde bağlantıya çevirir.

**Repo şablonları ([ADR-065](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-065)):** Şablon olarak işaretli bir repodan (`template_scope = MEMBERS`) yalnızca onu okuyabilenler yeni repo oluşturur. Tek istisna **kurumsal şablon**dur (`EVERYONE`). Yalnızca bir sistem ADMIN'i açar: üyeyse repo ayarlarından, değilse yalnızca bu alanı değiştiren yönetim ucundan (`PUT /v1/admin/repos/:ns/:repo/template`, gerekçe zorunlu, audit'te override olarak). Açılması audit'e düşer. Kurumsal şablondan herkes repo oluşturabilir: varsayılan dalın son dosyaları yeni repoya kopyalanır. Şablon reposunun kendisi gizli kalır: listede yalnızca adı ve açıklaması görünür, gezilemez, geçmişi kopyalanmaz. ADMIN/AUDITOR'ın sistem genelindeki okuma yetkisi şablon kullanımında sayılmaz. Erişilemeyen şablon, var olmayanla aynı yanıtı alır (`404 template_not_found`).

- **Sistem rolü** (`users.system_role`):
  - `ADMIN`: platform yönetimi ve tüm repoları okuma.
  - `AUDITOR`: tüm repoları ve audit log'u salt okuma, yönetim yetkisi yok. **Şirket sahibi bu roldedir** ([ADR-026](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-026)).
  - `PROJECT_MANAGER`: ekip projesi (proje namespace'i) oluşturabilir; başka sistem yetkisi yoktur ([ADR-035](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-035)).
  - `USER`: diğer herkes.
  - **Proje oluşturma** yalnızca `ADMIN` ve `PROJECT_MANAGER` içindir. Kişisel namespace'te repo oluşturma her aktif kullanıcıdadır.
  - Kullanıcıları ve sistem rollerini yalnızca `ADMIN` yönetir. Açık kayıt yoktur; ilk `ADMIN` sunucuda CLI ile oluşturulur ([ADR-036](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-036)).
- **Namespace sahipliği:** Kişisel namespace'in sahibi olan kullanıcı, o namespace'teki repolarda `OWNER` sayılır. Her kullanıcı kendi namespace'inde repo oluşturabilir.
- **Proje rolü** (`project_members.role`): `OWNER > MAINTAINER > DEVELOPER > REPORTER`.
- **Repository rolü (collaborator)** (`repository_members.role`):
  - Kişisel repolarda sahibin eklediği kullanıcılara verilir; sahip dışındaki herkesin tek erişim yolu budur.
  - Proje repolarında proje rolünü yalnızca yükseltir.
  - Yalnızca sistemde kayıtlı ve aktif kullanıcılar eklenebilir.
- **Etkin rol** = max(namespace sahipliği, proje rolü, repository rolü). Hiçbiri yoksa erişim yoktur.
- Roller ve izin matrisi **kodda sabittir** ([ADR-016](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-016)). Veritabanında yalnızca üyelikler tutulur.

```mermaid
flowchart TD
    start["Kullanıcı X, repo R'ye erişmek istiyor"] --> sys{"X ADMIN veya AUDITOR mu?"}
    sys -- evet --> sysread["Okuma izni<br/>audit: admin.repository.accessed"]
    sys -- hayır --> own{"R, X'in kişisel namespace'inde mi?"}
    own -- evet --> owner["Rol: OWNER"]
    own -- hayır --> collab{"X, R'nin collaborator'ı<br/>veya R'nin projesinin üyesi mi?"}
    collab -- evet --> role["Rol: en yüksek üyelik rolü"]
    collab -- hayır --> deny["Erişim yok, yanıt 404"]
```

#### Yöneticilerin başkalarının repolarındaki yetkileri

| Eylem | `ADMIN` | `AUDITOR` |
|---|:-:|:-:|
| Tüm repoları listeleme, gözatma, clone/fetch, PR ve review'ları okuma | ✅ | ✅ |
| Audit log okuma | ✅ | ✅ |
| Kullanıcı yönetimi (oluşturma, askıya alma, rol) | ✅ | – |
| Başkasının reposunda **yönetim eylemi**: collaborator ekleme/çıkarma, sahiplik devri, arşivleme, silme | ✅ (gerekçe zorunlu) | – |
| Başkasının reposuna push, merge, ayar değiştirme | – (önce kendini collaborator olarak eklemeli; bu da audit'e düşer) | – |

- Yöneticinin başkasının reposuna her erişimi `admin.repository.accessed` olarak audit'e yazılır (aynı oturumda aynı repo için günde bir kayıt). Yönetim eylemleri `admin.override` olarak gerekçesiyle kaydedilir.
- **Sahiplik devri:** İşten ayrılan bir kullanıcının kişisel repoları, `ADMIN` tarafından başka bir kullanıcıya veya projeye taşınabilir. Disk yolu değişmez ([ADR-014](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-014)).
- **Şeffaflık:** Kullanıcılara, kişisel repolar dahil tüm repoların yöneticiler tarafından görülebildiği arayüzde ve kullanım politikasında açıkça bildirilir.

### 4.2 İzin matrisi (başlangıç)

| İzin | REPORTER | DEVELOPER | MAINTAINER | OWNER |
|---|:-:|:-:|:-:|:-:|
| `repository.read` (gözat, clone, fetch) | ✅ | ✅ | ✅ | ✅ |
| `comment.create` (PR ve issue yorumu) | ✅ | ✅ | ✅ | ✅ |
| `issue.create` (issue açma; kendi issue'sunu düzenleme ve kapatma) | ✅ | ✅ | ✅ | ✅ |
| `issue.triage` (etiket, atanan, başkasının issue'sunu kapatma/düzenleme) | – | ✅ | ✅ | ✅ |
| `ci.run` (CI çalıştırmasını yeniden başlatma, iptal; görmek `repository.read`, [ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060)) | – | ✅ | ✅ | ✅ |
| `repository.push` (korumasız branch) | – | ✅ | ✅ | ✅ |
| `pull_request.create` (fork olmadığından kaynak branch'i push edebilmek gerekir) | – | ✅ | ✅ | ✅ |
| `review.approve` | – | ✅ | ✅ | ✅ |
| `pull_request.merge` (kurallar sağlanırsa) | – | ✅* | ✅ | ✅ |
| `branch.protected.push` (kural izin veriyorsa) | – | – | ✅* | ✅* |
| `release.manage`, `tag.create` | – | – | ✅ | ✅ |
| `repository.settings`, `branch_protection.manage` (etiket tanımları, [ADR-058](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-058); CI secret'ları ve zorunlu kontroller, [ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060) dahil) | – | – | ✅ | ✅ |
| `security_alert.manage`: bağımlılık uyarısını gerekçeyle kapatma ve yeniden açma ([ADR-074](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-074)) | – | – | ✅ | ✅ |
| `repository.create` (projede) | – | – | ✅ | ✅ |
| `member.manage`: collaborator/üye ekleme (kendinden düşük rol) | – | – | ✅ | ✅ |
| `repository.delete`, `repository.transfer`, `repository.archive`, `project.delete`, `project.settings` | – | – | – | ✅ |

\* Protected branch kuralındaki `merge_min_role` / `push_min_role` değerine bağlıdır ([ADR-043](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-043)): kural rolü `DEVELOPER`, `MAINTAINER` veya `OWNER` yapabilir. Korumalı branch'te silme, force push ve (PR zorunluysa) doğrudan push OWNER ve ADMIN dahil herkese kapalıdır; gevşetmek için kural değiştirilir ve audit'e düşer. Tag'ler branch kurallarından bağımsızdır: her tag yazması `tag.create` ister ve yayınlanmış bir release'in tag'i kimse tarafından taşınamaz veya silinemez ([ADR-044](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-044) §1–2).

Her aktif kullanıcı **kendi kişisel namespace'inde** `repository.create` iznine sahiptir.

### 4.3 Uygulama

```mermaid
flowchart LR
    req["HTTP isteği"] --> authn["AuthGuard<br/>session / PAT"]
    authn --> perm["PermissionGuard<br/>@RequirePermission('repository.push')"]
    perm --> resolve["RepositoryResolver<br/>slug'dan id ve üyelik"]
    resolve --> decide{"AccessPolicy.can()"}
    decide -- evet --> svc["Servis<br/>(ikinci kontrol: kaynak sahipliği)"]
    decide -- hayır --> deny["404 (gizli kaynak) / 403 (görünür kaynak)"]
```

Yetki kararı tek bir yerde verilir: `AccessPolicy`. Controller'lar ve Git transport katmanı (HTTP, SSH, hook) **aynı** fonksiyonu çağırır.

## 5. Kimlik doğrulama

### 5.1 Parola

| Parametre | Değer |
|---|---|
| Algoritma | **Argon2id** (`@node-rs/argon2`, [ADR-023](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-023)) |
| Parametreler (başlangıç) | `m = 64 MiB`, `t = 3`, `p = 1`, 16 bayt salt, 32 bayt çıktı. Sunucu kapasitesine göre login ~250–500 ms olacak şekilde ayarlanır. Parametreler PHC string'de saklanır, yükseltmede login sırasında yeniden hash'lenir. |
| Politika | En az 6 karakter ([ADR-078](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-078); önceden 12), en fazla 128 (Argon2 maliyetini sınırlar). Karmaşıklık zorunluluğu yok. Parola kullanıcı adını içeremez (e-postanın yerel kısmı kontrolü ADR-078 §4 ile kaldırıldı). Yaygın parolalara karşı yerel liste kontrolü yapılır: kodda gömülü kısa liste (Faz 2, web ve API) ve yalnızca API'de ~164 000 parolalık çevrimdışı sızıntı listesi (Faz 9, [ADR-051](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-051); 6–11 karakterlik en yaygın ~91 000 parola ADR-078 ile eklendi). Doğrulama paylaşılan şemayla hem web'de hem API'de yapılır; karar API'dedir. |
| Değiştirme | Mevcut parola + MFA istenir. Değişiklik sonrası **diğer tüm oturumlar iptal edilir**. |
| Sıfırlama ([ADR-031](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-031)) | **Faz 2:** Yönetici başlatır. Sistem tek kullanımlık bir sıfırlama bağlantısı üretir (256 bit, SHA-256 ile saklanır, 24 saat geçerli). Yönetici bu bağlantıyı kullanıcıya şirket içi bir kanaldan iletir. Kullanıcı ilk girişte yeni parola belirler. İşlem audit'e yazılır. **SMTP hazır olunca (Faz 9):** e-posta ile self-servis sıfırlama (30 dk geçerli). Her iki durumda da tüm oturumlar ve MFA ara oturumları iptal edilir. SMTP ayarlıysa yöneticinin ürettiği aktivasyon ve sıfırlama bağlantıları da doğrudan kullanıcının e-postasına gider, yönetici bağlantıyı görmez ([ADR-053](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-053)). |
| Başarısız deneme | Hesap kalıcı olarak **kilitlenmez**, çünkü kilitleme başkasının hesabını bilerek kilitlemek için kullanılabilir (DoS). Bunun yerine hesap bazlı kademeli gecikme uygulanır: art arda 5 hatadan sonra `locked_until` = 1, 2, 4, 8, en fazla 15 dk. Gecikme sürerken parola **doğrulanmaz** ve `429` döner. Var olmayan kullanıcı adları için aynı sayaç bellekte tutulur, böylece `429` hesabın varlığını ele vermez. IP bazlı limit ayrıca uygulanır (§7). Her başarısız deneme `auth.login.failed` olarak audit'e yazılır (parola yazılmaz). Başarılı giriş sayacı sıfırlar. |

### 5.2 MFA / TOTP

> **Şimdilik kapalı ([ADR-061](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-061)):** `MFA_ENABLED=false` varsayılanıyla herkes yalnızca parolayla girer; aşağıdaki kurallar `MFA_ENABLED=true` olduğunda geçerlidir. Risk ve kalan önlemler ADR-061'de.

- RFC 6238: SHA-1, 6 hane, 30 sn, ±1 adım tolerans. `last_used_step` ile aynı kodun (ve daha eski adımların) tekrar kullanımı engellenir. Uygulama `node:crypto` HMAC ile yazılır ve RFC 6238 test vektörleriyle doğrulanır (ek bağımlılık yok). Secret 160 bit rastgeledir.
- Secret, **AES-256-GCM** ile şifrelenir (AAD: kullanıcı kimliği). Anahtar `MFA_ENCRYPTION_KEY` secret'ıdır (base64, 32 bayt), `MFA_ENCRYPTION_KEY_ID` ile rotasyon desteklenir.
- Etkinleştirme: mevcut parola istenir, QR (ve elle giriş için secret) gösterilir, doğrulama kodu girilince faktör onaylanır ve 10 kurtarma kodu **bir kez** gösterilir. Kodlar 16 base32 karakterdir (80 bit, `XXXX-XXXX-XXXX-XXXX`), **SHA-256** ile saklanır ve atomik olarak **tek kullanımlıktır**. Kurtarma kodlarının yenilenmesi parola ve TOTP kodu ister ve eski kodları geçersiz kılar.
- MFA doğrulamasında bir `MFA_PENDING` oturumu en fazla 5 hatalı kod kabul eder; 5. hatada oturum iptal edilir ve kullanıcı parolayla yeniden başlamak zorunda kalır. Yüksek entropili koda Argon2 gerekmez; Argon2 kullanılsaydı her denemede 10 pahalı hash hesaplanır ve bu DoS yüzeyi açardı.
- **MFA kurtarma (cihaz ve kodlar kaybolursa):** Yalnızca `ADMIN` sıfırlayabilir. Kimlik şirket içi prosedürle doğrulanır, gerekçe zorunludur. Kullanıcının tüm oturumları ve PAT'leri iptal edilir ve olay audit'e yazılır. Bir `ADMIN` kendi MFA'sını sıfırlayamaz; bunu başka bir `ADMIN` yapar.
- `ADMIN` ve `AUDITOR` rolleri için MFA **zorunludur**, çünkü bu roller tüm repoları görebilir. Bu rollerde MFA'sı olmayan kullanıcı parolayla giriş yaptığında `MFA_ENROLLMENT` oturumu alır: yalnızca MFA kurulumu yapabilir, kurulum tamamlanınca oturum yenilenir. Bu rollerde MFA kapatılamaz. Diğer kullanıcılar MFA'yı isteğe bağlı açar. Yalnızca yerel geliştirmede `MFA_ENFORCE=false` ile bu zorunluluk kaldırılabilir; üretimde (`NODE_ENV=production`) API bu ayarla açılmaz ([ADR-052](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-052)).
- MFA etkinleştirme, kapatma, kurtarma kodu kullanımı ve yönetici sıfırlaması audit'e yazılır (`auth.mfa.*`).

### 5.3 Oturum (session) yönetimi

[ADR-011](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-011): Sunucu tarafı oturum, JWT değil.

| Konu | Karar |
|---|---|
| Token | 256 bit rastgele değer (`crypto.randomBytes(32)`, base64url). DB'de yalnızca `sha256(token)` tutulur. Token loglanmaz ve yanıt gövdesinde dönmez; yalnızca cookie'dedir. |
| Durumlar | `MFA_PENDING` (parola doğru, TOTP bekleniyor; 5 dk; yalnızca MFA doğrulama ve logout), `MFA_ENROLLMENT` (MFA zorunlu rol, faktör yok; 15 dk; yalnızca MFA kurulumu, oturum bilgisi ve logout), `ACTIVE` (tam yetki). Diğer tüm uçlar `ACTIVE` ister. |
| Cookie | `__Host-tayyar_session`, `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, Domain yok. Tarayıcılar `http://127.0.0.1` / `localhost` için `Secure` cookie'yi kabul eder, bu yüzden geliştirmede de `Secure` kapatılmaz. JWT veya `localStorage` kullanılmaz. |
| Süreler | Hareketsizlik 8 saat, mutlak 7 gün. `ADMIN`/`AUDITOR` için 1 saat ve 12 saat (yapılandırılabilir). |
| Yenileme (rotation) | Her login yeni bir session oluşturur; istekte gelen eski session cookie'si varsa iptal edilir (session fixation koruması). MFA doğrulamasında, MFA kurulumunda ve parola değişiminde mevcut session iptal edilip yeni token verilir. Sistem rolü değişince kullanıcının tüm session'ları iptal edilir. |
| İptal | Logout, parola değişimi (diğer tüm oturumlar), parola sıfırlama (tüm oturumlar; ayrıca tüm PAT'ler iptal edilir ve SSH key'ler silinir, [ADR-075](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-075)), kullanıcı askıya alma, MFA sıfırlama ve rol değişimi. Kullanıcı aktif oturumlarını görebilir ve tek tek kapatabilir. Hesaba yeni PAT ya da SSH key eklenince sahibine e-posta gider (değer içermez). |
| Askıya alma / devre dışı bırakma | **Tüm kimlik bilgileri anında geçersiz olur:** session'lar ve PAT'ler iptal edilir (`revoked_at`), SSH key'ler silinir (parmak izleri audit'e; yeniden etkinleştirme hiçbirini geri getirmez, [ADR-057](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-057)), yeni login reddedilir. Ayrıca her session, PAT ve SSH key doğrulaması her kullanımda `users.status = ACTIVE` kontrolü yapar; `AuthorizedKeysCommand` askıdaki kullanıcı için boş yanıt döner. Bu sayede devam eden yeni bağlantılar reddedilir. O anda sürmekte olan Git transport'u tamamlanabilir (en fazla transport zaman aşımı kadar). |
| Yöneticinin parola belirlemesi ve kullanıcı silme | [ADR-077](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-077): `ADMIN` başka bir kullanıcının parolasını aynı politikayla belirleyebilir (kendi hesabına değil); kullanıcının oturumları ve kullanılmamış bağlantıları iptal edilir, parola hiçbir yere yazılmaz ve SMTP açıksa kullanıcıya bilgi e-postası gider. Silme, kullanıcı adını yeniden yazmayı ister; iz bırakmış kullanıcı anonimleştirilir (`DEACTIVATED`), tüm kimlik bilgileri yukarıdaki gibi biter. |
| `last_seen_at` | En fazla 60 sn'de bir yazılır (her istekte DB yazması yapılmaz) |
| Süre denetimi | Her istekte `revoked_at`, `idle_expires_at`, `absolute_expires_at` ve `users.status` kontrol edilir; biri geçersizse `401`. Hareketsizlik süresi kayan pencereyle (en fazla 60 sn'de bir yazılarak) uzatılır, mutlak süre uzatılmaz. |

```mermaid
sequenceDiagram
    autonumber
    participant B as Tarayıcı
    participant A as AuthController
    participant D as PostgreSQL

    B->>A: POST /api/v1/auth/login {kullanıcı, parola}
    A->>A: rate limit (IP + hesap)
    A->>D: kullanıcı, durum, locked_until
    A->>A: argon2id verify (kullanıcı yoksa da sahte verify: zamanlama eşitliği)
    alt MFA etkin
        A->>D: session (state=MFA_PENDING, 5 dk)
        A-->>B: 200 {mfaRequired: true} + cookie
        B->>A: POST /api/v1/auth/mfa {code}
        A->>D: TOTP doğrula, last_used_step güncelle
        A->>D: eski session iptal, yeni session (state=ACTIVE)
    else MFA yok
        A->>D: session (state=ACTIVE; MFA zorunlu rolde faktör yoksa MFA_ENROLLMENT)
    end
    A->>D: audit auth.login.succeeded
    A-->>B: 200 + Set-Cookie __Host-tayyar_session
```

### 5.4 Personal Access Token (HTTPS Git ve API)

- Biçim: `tyrp_` + 32 bayt base62 + 6 haneli checksum. Prefix sayesinde secret scanning araçları token'ı tanıyabilir.
- DB'de `sha256(token)` tutulur. Token yüksek entropili olduğundan Argon2 gerekmez ve doğrulama sabit zamanlı yapılır.
- **Son kullanma tarihi zorunludur** (en fazla 365 gün). Token yalnızca oluşturulduğu anda bir kez gösterilir.
- Scope'lar: `repository:read`, `repository:write` (read'i kapsar), `api:read`, `api:write` (read'i kapsar). İleride repository bazlı kısıtlama (fine-grained) eklenebilir.
- **Faz 2:** PAT oluşturma, listeleme ve iptal; API'de `Authorization: Bearer` ile kullanım (`api:read` GET uçları, `api:write` diğerleri). Kimlik doğrulama, PAT, MFA ve yönetim uçları **yalnızca session** ile çağrılabilir; PAT ile yeni PAT üretilemez. Git'te kullanım Faz 5'te.
- **Yayın anahtarı ([ADR-082](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-082)):** `tyrd_` önekli, tek bir repoya özel token. Git HTTPS'te yalnızca o repoda ve yalnızca okuma (`upload-pack`) için geçerlidir; push `403`, başka repo `404`, REST API'de kabul edilmez (yalnızca kendi yayın sonucunu bildirir). Bir bakımcının oturumundan alınan tek kullanımlık kodla, sunucuda çalışan betik tarafından oluşturulur; sunucuda komut satırına hiç yazılmaz. "Bağlantıyı kaldır" anında geçersiz kılar.
- **Bilgisayarını bağla ([ADR-080](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-080)):** Oturumdaki kullanıcı tek kullanımlık, 10 dakikalık bir kod alır (yalnızca session); terminalde çalıştırılan betik bu kodu bir kez, yalnızca `repository:write` scope'lu ve o bilgisayarın adını taşıyan bir PAT ile değiştirir ve git kimliğini hesaptan ayarlar. Parola terminale yazılmaz. Kodun yalnızca özeti saklanır; kod ve token audit'e ve Nginx günlüğüne yazılmaz; değişim ucu IP başına dakikada 10 denemeyle sınırlıdır.
- Git HTTPS'te parola **kabul edilmez**, yalnızca PAT kabul edilir. Böylece MFA atlatılamaz. Basic auth'taki kullanıcı adı token sahibiyle eşleşmezse `401` döner (karışık kimlik loglanmaz).
- Etkin izin = kullanıcının RBAC izni ∩ token scope'u. Kullanıcı `ACTIVE` değilse token geçersizdir.
- Nginx erişim loglarına `Authorization` header'ı yazılmaz. URL içinde token (`https://user:token@…`) kullanımı dokümantasyonda önerilmez; credential helper önerilir.

### 5.5 SSH public key doğrulaması

- Kabul edilen türler: `ssh-ed25519`, `ecdsa-sha2-nistp256/384/521`, en az 3072 bit `ssh-rsa`. **DSA reddedilir.**
- Eklenirken: format ayrıştırılır, `ssh-keygen -l -f -` (stdin ile) parmak izi hesaplanır, SHA-256 fingerprint global olarak unique olmalıdır (aynı key iki kullanıcıda olamaz).
- sshd, key'leri dosyadan değil `AuthorizedKeysCommand` ile iç API'den (`:3101`) okur. Bu sayede kaldırılan key ve askıya alınan kullanıcı **anında** geçersiz olur. İç API'ye ulaşılamazsa komut boş döner ve giriş **reddedilir** (fail closed).
- Dönen satır: `restrict,command="tayyar-serve <key-id>" <key>`.
- **Sunucu host key'leri kalıcıdır:** İlk kurulumda bir kez üretilir (yalnızca `ed25519` ve `rsa-4096`), secret volume'de saklanır ve yedeklenir. Container yeniden oluşturulduğunda değişmezler. Aksi halde kullanıcılar "host key değişti" uyarısını kabul etmeye alışır ve bu MITM saldırısını kolaylaştırır. Parmak izleri kullanıcı dokümantasyonunda yayınlanır.

## 6. Git erişim güvenliği

| Kontrol | Uygulama |
|---|---|
| Kabuk erişimi yok | SSH kullanıcısının shell'i `nologin`. `restrict` + forced command. Wrapper yalnızca `git-upload-pack` ve `git-receive-pack` kabul eder. `git-upload-archive` **kapalıdır** ([ADR-033](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-033)); arşiv indirme web üzerinden, limitlerle yapılır. |
| Protokol | SSH'ta yalnızca `GIT_PROTOCOL` ortam değişkeni kabul edilir (`AcceptEnv GIT_PROTOCOL`, wrapper yalnızca `version=2` değerini geçirir). HTTP'de dumb protocol yoktur, yalnızca 3 Smart HTTP ucu açıktır. |
| İç API | Hook, key sorgusu ve SSH yetkilendirme uçları ayrı porttadır (`:3101`) ve yalnızca `gitint` ağından ve container içinden erişilebilir ([ADR-027](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-027)). Her çağıran ayrı bir token kullanır: key sorgusu için salt okunur token, SSH yetkilendirme token'ı ve repo/kullanıcıya bağlı, en fazla 10 dk geçerli HMAC hook token'ı. |
| Yol çözümleme | `<namespace>/<repo>.git` → DB → UUID → `/srv/git/repositories/ab/cd/<uuid>.git`. Kullanıcı girdisi dosya yolunda kullanılmaz. |
| Yetki | HTTP, SSH ve hook katmanları aynı `AccessPolicy` fonksiyonunu kullanır. |
| Protected branch | `pre-receive` hook'u backend'e danışır. Hook'lar `core.hooksPath` ile platformun salt okunur dizinine bağlanır, repo içindeki `hooks/` kullanılmaz. |
| Gizli ref'ler | `refs/pull/*` push'a kapalıdır (`receive.hideRefs`). |
| Push'ta secret taraması | pre-receive, push'la gelen yeni commit'lerin eklenen satırlarında özel anahtar, bilinen token biçimleri, parolalı bağlantı adresleri, gizli adlı yüksek entropili değerler ve `.env` dosyaları arar; bulguda push'u reddeder. Mesajda değer maskelenir, audit'te ve logda değer yoktur. Satır işareti `tayyar:allow-secret`; repo ayarından kapatılabilir (audit'li). Sınır aşımında uyarıyla kabul ([ADR-064](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-064)). |
| Web'den commit | Tarayıcıdan dosya düzenleme/yükleme ([ADR-067](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-067)) kancadan geçmez; `repository.push` yetkisi, arşiv, yazma kapısı, dal kuralları, dal koruması ve secret taraması uygulama içinde push'la aynı fonksiyonlarla uygulanır. Yol doğrulaması: göreli, `.`/`..`/`.git` parçası yok, NUL/kontrol karakteri ve `\` yok. Dosya 10 MB, commit 25 MB / 100 dosya; uca özel gövde sınırı. Audit'te içerik yok. |
| Obje bütünlüğü | `receive.fsckObjects=true`, `transfer.fsckObjects=true` |
| İzolasyon | Repo dizinleri `git:git 0700`. `api` ve `git-ssh` **aynı UID (ör. 10001) ve aynı base image / Git sürümüyle** çalışır. Farklı UID olursa Git'in `safe.directory` korumasına takılır; farklı Git sürümü ise repo formatı ve hook davranışında sapmaya yol açar. Diğer container'lar volume'ü mount etmez. |
| Git sürümü | Image'da sabitlenir, en az 2.45 olur. Git güvenlik duyuruları takip edilir ve yama 7 gün içinde uygulanır. |

Ayrıntılar: [GIT_ENGINE_DESIGN](GIT_ENGINE_DESIGN.md).

## 7. Web uygulaması güvenliği

| Tehdit | Kontrol |
|---|---|
| **CSRF** | `SameSite=Lax` cookie, durum değiştiren tüm isteklerde (login ve parola sıfırlama dahil) `Origin`/`Referer` kontrolü (`APP_ORIGINS` listesi; ikisi de yoksa ret) ve session'lı isteklerde CSRF token (`X-CSRF-Token` header). Token sunucuda saklanmaz: `base64url(HMAC-SHA256(key = session token, "tayyar-csrf-v1"))`. Session token'ı `HttpOnly` cookie'de olduğundan başka origin bu değeri hesaplayamaz; DB'deki `sha256(token)` ile de türetilemez. İstemci token'ı `GET /api/v1/auth/session` yanıtından alır, sabit zamanlı karşılaştırılır. Session yenilenince token da değişir. GET istekleri yan etkisizdir. PAT ile gelen isteklerde cookie kullanılmadığından CSRF uygulanmaz. Mutation'lar yalnızca tarayıcıdan `/api`'ye gider; Next.js Server Actions mutation için kullanılmaz ([SYSTEM_ARCHITECTURE §9](SYSTEM_ARCHITECTURE.md#9-frontend-mimarisi)). |
| **İstemci IP'si** | API, `X-Forwarded-For` değerine yalnızca güvenilir proxy'lerden (Nginx, web) geldiğinde güvenir (`TRUSTED_PROXIES`, Express `trust proxy`; varsayılan `loopback`, `full` profilinde `uniquelocal`). Audit ve rate limit gerçek istemci IP'sini kullanır. |
| **XSS** | React'in otomatik escape'i. Markdown → HTML çıktısı allowlist tabanlı sanitize edilir (`rehype-sanitize` / DOMPurify). Nonce tabanlı sıkı **CSP**: `default-src 'self'; script-src 'self' 'nonce-…'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'`. Next.js için eklenenler ve sayfaların istek anında render edilmesi: [ADR-037](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-037). Arayüz worker çalıştırmadığı için `worker-src 'none'`; Nginx ayrıca `Cross-Origin-Resource-Policy: same-origin` ekler (Faz 9 ZAP taraması, [rapor](../security/ZAP_REPORT_PHASE_9.md)). |
| **Ham dosya / dosya görüntüleme** | Kod görüntüleyici metni escape eder. `/raw/...` yanıtları `Content-Type: text/plain; charset=utf-8`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'`, ikili dosyalarda `application/octet-stream` + `Content-Disposition: attachment` ile gönderilir. İçerik imzası PNG/JPEG/GIF/WebP olan görseller kendi türüyle satır içi sunulur; SVG ve HTML asla ([ADR-020](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-020)). |
| **Pages (Faz 15)** | Kullanıcı HTML/JS'i yalnızca `PAGES_DOMAIN` altındaki site adlarında çalışır; Nginx'in pages bloğu yalnızca `/_pages/`'e iletir, API `Host`'u doğrular. Yanıtlar `nosniff`, `frame-ancestors 'self'`, `X-Robots-Tag: noindex`; yalnızca `GET`/`HEAD`. Site çerezi `__Host-tayyar_pages` (`HttpOnly`, `Secure`, `SameSite=Lax`), giriş kodu 60 sn ve tek kullanımlık, `path` yalnızca göreli yol. Build çıktısı yol kaçışı, bağlantı ve boyut için doğrulanır, secret kurallarıyla taranır ([ADR-066](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-066)). |
| **SQL injection** | Yalnızca Prisma ve tagged `$queryRaw`. Lint ile `$queryRawUnsafe` / `$executeRawUnsafe` yasaklanır. |
| **Girdi doğrulama** | Tüm body, query ve param değerleri zod şemalarıyla doğrulanır (`StandardSchemaValidationPipe`). Bilinmeyen alanlar reddedilir. |
| **Rate limiting** | Nginx: IP başına genel limit (Faz 10). Uygulama (`@nestjs/throttler`, uç ve istemci IP'si başına; yük testinde doğrulandı, [LOAD_TEST_2026-12](../development/LOAD_TEST_2026-12.md) §3): genel 300/dk, login 20/dk, MFA doğrulama 10/5 dk, parola sıfırlama tamamlama 10/saat. Hesap bazlı: kademeli gecikme (§5.1) ve oturum başına 5 hatalı MFA kodu (§5.2). Limit aşımında `429` ve `Retry-After`. Tek instance'ta in-memory, çoklu instance'ta Redis. |
| **Güvenlik header'ları** | `Strict-Transport-Security: max-age=31536000; includeSubDomains`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (kamera/mikrofon/konum kapalı), `X-Frame-Options: DENY` |
| **Hesap numaralandırma** | Login, sıfırlama ve kayıt yanıtları kullanıcının var olup olmadığını belli etmez. |

## 8. Audit Log

**Kaydedilen olaylar (en az):** `auth.login.succeeded/failed`, `auth.logout`, `auth.mfa.enabled/disabled`, `auth.password.changed/reset/set_by_admin`, `session.revoked`, `pat.created/revoked/used(ilk kullanım)`, `device_link.issued/used`, `deploy_target.link_issued/connected/revoked`, `ssh_key.added/removed`, `user.created/suspended/role_changed/deleted`, `project.*`, `member.added/removed/role_changed`, `repository.created/deleted/archived/transferred`, `collaborator.added/removed/role_changed`, `admin.repository.accessed`, `branch_protection.*`, `git.push` (ref, eski ve yeni sha, force), `git.push.rejected`, `pull_request.merged`, `release.published`, `admin.override`.

- Kayıt yazımı, iş işlemiyle **aynı transaction** içinde yapılır. Kaydedilemeyen kritik işlem başarılı sayılmaz. İstisna `git.push`: push DB transaction'ı değildir, post-receive'de ayrı yazılır. post-receive başarısız olursa push yine de gerçekleşmiştir; bu yüzden pre-receive aşamasında `git.push.attempted` kaydı da tutulur ve uzlaştırma işi eksik kayıtları tamamlar.
- Metadata'da **parola, token, cookie, TOTP kodu, dosya içeriği bulunmaz**.
- Değiştirilemezlik `tayyar_app` rolünün yalnızca `INSERT/SELECT` yetkisi (Faz 2) ve trigger ile sağlanır. Hash zinciri insert sırasında değil, **mühürleme işiyle** hesaplanır (eşzamanlılık yarışını önlemek için, [DATABASE_DESIGN §3](DATABASE_DESIGN.md#3-bütünlük-ve-eşzamanlılık)). Son hash periyodik olarak WORM/harici depoya yazılır (Faz 9). **Faz 9 uygulaması ([ADR-049](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-049)):** zincir veritabanında `audit_seal()` (`SECURITY DEFINER`) ile 5 dakikada bir hesaplanır, `audit_verify()` günlük ve istek üzerine doğrular, son hash çapa dosyasına (`AUDIT_ANCHOR_FILE`, yalnızca ekleme) yazılır. Dışa aktarma CSV/NDJSON, kendisi de audit'e yazılır.

## 9. Altyapı ve ağ izolasyonu

| Kontrol | Uygulama |
|---|---|
| Docker ağları | `edge` (nginx, git-ssh; port yayınlayan tek ağ), `app` (internal: nginx, web, api), `gitint` (internal: api, git-ssh; yalnızca iç API `:3101`), `data` (internal: api, postgres, redis). `web` hiçbir zaman `data` veya `gitint` ağında değildir. |
| Port yayını ve internal ağ | Docker, yalnızca internal ağlara bağlı container'ın portunu yayınlamaz (test edildi). Ana compose dosyası üretime benzer yapıdadır ve Postgres portu yoktur. `docker-compose.dev.yml` override'ı Postgres'i ek bir `devhost` ağına bağlar ve **yalnızca** `127.0.0.1:5440`'ı yayınlar ([ADR-029](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-029)). |
| Dışa çıkış (egress) | Internal ağlarda dışa çıkış yoktur. SMTP gerektiğinde (Faz 9) yalnızca `api`'nin bağlandığı ayrı bir `egress-smtp` ağı veya şirket içi relay kullanılır, genel internet çıkışı verilmez. CI iş konteynerleri (Faz 12) yalnızca `ci-jobs` ağına (köprü `tayyar-ci`) bağlanır: paket ve imaj indirmek için internete (veya `CI_HTTP_PROXY`'ye) çıkar, güvenlik duvarı bu köprüden RFC 1918, link-local/metadata, loopback ve platform ağlarına çıkışı keser. `runner` iç API'ye `gitint` (internal) ağından ulaşır; iş konteynerleri bu ağa bağlanmaz ([ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060) §6). |
| PostgreSQL | Üretimde host'a port açılmaz. Uygulama `tayyar_app` rolüyle (yalnızca DML) bağlanır, DDL `tayyar_migrator`'dadır, superuser kullanılmaz ([DATABASE_DESIGN §3.2](DATABASE_DESIGN.md#32-veritabanı-rolleri-adr-028)). |
| Container sertleştirme | Non-root kullanıcı (`api` ve `git-ssh` aynı UID), `read_only: true` root FS (yazılabilir alanlar volume/tmpfs; Next.js için `.next/cache` tmpfs), `cap_drop: [ALL]` (git-ssh'ta sshd için gereken minimum yetenekler eklenir), `no-new-privileges`, digest ile sabitlenmiş image'lar, düzenli güncelleme. **Docker socket yalnızca `runner`'a mount edilir** (CI işlerini başlatmak için, [ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060) §4), başka hiçbir container'a edilmez; `api` Docker'a erişemez. |
| Kaynak limitleri | Container başına CPU ve bellek limitleri. `api` içinde eşzamanlı Git süreç limiti. Git storage ve DB için disk doluluk alarmları (%80 uyarı, %90 kritik). Disk dolarsa push'lar yarıda kalır, bu yüzden pre-receive boş alan eşiğinin altında push'u reddeder. |

## 10. Secret yönetimi

| Ortam | Yöntem |
|---|---|
| Geliştirme | Kök `.env` (git-ignored, `chmod 600`). Şablon: `.env.example`, yalnızca yer tutucu değerler içerir. |
| Staging/Üretim | Docker secrets / salt okunur dosyalar. Image'lara ve compose dosyasına secret gömülmez. Secret envanteri: `DATABASE_URL_FILE` (tayyar_app), `MIGRATION_DATABASE_URL_FILE` (tayyar_migrator, yalnızca migration job'ında), `MFA_ENCRYPTION_KEY_FILE` (TOTP secret şifreleme), `HOOK_TOKEN_SECRET_FILE` (HMAC), `SSH_KEYS_LOOKUP_TOKEN_FILE`, `SSH_AUTHORIZE_TOKEN_FILE`, `CI_RUNNER_TOKEN_FILE` (runner ↔ iç API, Faz 12), SSH host key'leri, TLS özel anahtarı, yedek şifreleme anahtarı (platform dışında da saklanır). |
| Rotasyon | `MFA_ENCRYPTION_KEY` key-id (`MFA_ENCRYPTION_KEY_ID`) ile sürümlenir: rotasyon sırasında eski anahtar `MFA_PREVIOUS_ENCRYPTION_KEY` + `_ID` ile verilir, eski anahtarla şifreli secret okunur ve girişte yeni anahtarla yeniden yazılır; `mfa-rekey` kalanları taşır (ADR-056 §12, INSTALL.md). DB parolası ve iç servis token'ı rotasyonu runbook'ta tanımlanır (`docs/security/`). |
| Sızıntı önleme | `.gitignore`, pre-commit secret taraması (ör. gitleaks), CI'da tarama, log redaction |

## 11. Yedekleme

> **Faz 9 değişikliği ([ADR-050](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-050)):** Dosya sistemi snapshot'ı yerine yazma dondurma altında `pg_dump` ve repo başına `git bundle` (her sunucuda çalışır), Node `crypto` ile AES-256-GCM şifreleme ve imzalı manifest. RPO/RTO hedefleri (Q8) ürün sahibi kararıyla ertelendi; sunucunun tamamının yedeği sonra planlanacak. Aşağıdaki snapshot adımı, sunucu snapshot destekliyse dondurma süresini kısaltmak için eklenebilecek seçenek olarak kalır.

- **Kapsam:** PostgreSQL (temel yedek + WAL arşivleme ile PITR), Git storage, SSH host key'leri ve secret'lar (ayrı ve farklı anahtarla).
- **Tutarlı yedek prosedürü** ([ADR-034](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-034)):
  1. **Yazma dondurma:** `maintenance.write_freeze = true` bayrağı açılır. pre-receive ve web yazma uçları yeni yazmaları geçici hata mesajıyla reddeder; okumalar devam eder. Süre saniyeler mertebesindedir.
  2. Aktif yazmaların bitmesi beklenir (repo bazlı advisory lock'lar alınır).
  3. Git storage'ın **dosya sistemi snapshot'ı** alınır (LVM/ZFS/btrfs) ve DB'de bir restore point işaretlenir (`pg_create_restore_point`).
  4. Dondurma kaldırılır. Snapshot'tan şifreli yedek arka planda kopyalanır.
- **Yasak:** Çalışan bir repo dizinini snapshot olmadan `rsync`/`cp` ile kopyalamak. `packed-refs`, loose ref ve pack dosyaları farklı anlarda kopyalanır ve repo bozuk geri yüklenebilir.
- **Geri yükleme sonrası uzlaştırma:** Diskteki ref'ler doğruluk kaynağıdır. Uzlaştırma işi şunları raporlar ve düzeltir: DB'de olup diskte olmayan repolar, diskte olup DB'de olmayan repolar (`trash/`'e taşınır), objesi olmayan PR `head_sha` değerleri (PR "güncelleme gerekli" olarak işaretlenir).
- **Saklama:** Yedek saklama süresi, `trash/` purge süresinden (30 gün) **uzun** olmalıdır (öneri: 90 gün).
- **Şifreleme:** İstemci tarafında şifreleme (ör. restic veya age). Anahtarlar yedek deposundan ayrı saklanır.
- **Bağımsızlık:** 3-2-1 kuralı. En az bir kopya farklı fiziksel lokasyonda ve platformdan bağımsız kimlik bilgileriyle tutulur. Yedek sunucusu platform sunucusundan yedek silemez (append-only / immutable hedef).
- **Doğrulama:** Aylık otomatik geri yükleme testi (`git fsck --full`, DB bütünlük kontrolü, uzlaştırma raporu). **Hedefler (kesin, Q8):** RPO ≤ 1 saat (WAL sürekli, Git saatlik snapshot), RTO ≤ 4 saat ([ADR-034](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-034)).

## 12. Tedarik zinciri ve geliştirme güvenliği

- `pnpm-lock.yaml` commit'lenir. CI `pnpm install --frozen-lockfile` kullanır.
- Install script'leri yalnızca `pnpm-workspace.yaml` → `allowBuilds` listesindeki paketler için çalışır.
- Yeni bağımlılık eklemek gerekçe ister (PR açıklamasında). Düzenli `pnpm audit` ve güncelleme yapılır.
- Dış servise telemetri gönderen paket kullanılmaz ([ADR-008](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-008)).

## 13. Güvenlik testleri

| Tür | Ne zaman |
|---|---|
| Unit test: yetki matrisi (her rol × her izin) | Faz 3 ve sonrası her değişiklikte |
| Git enjeksiyon testleri (`-` ile başlayan ref'ler, `..`, NUL, `--upload-pack`, uzun girdiler) | Faz 5 |
| IDOR testleri (başka projenin repo'su, PR'ı, yorumu) | Faz 4 ve sonrası |
| CSRF, XSS (Markdown payload seti), header kontrolleri | Faz 2, 4 ve 9 |
| Bağımlılık taraması, secret taraması (CI) | Faz 1 ve sonrası |
| Dinamik tarama (OWASP ZAP), harici pentest | Faz 9–10 |

## 14. Kontrol–faz eşlemesi

| İlke | Faz |
|---|---|
| Yalnızca private repository (public/internal yok), yönetici görünürlüğü | 3–4 |
| Argon2id, session, CSRF, rate limit (auth) | 2 |
| MFA/TOTP | 2 |
| RBAC, backend yetki doğrulaması | 3 |
| SQL injection koruması | 1 ✅ (Prisma), lint kuralı 1 |
| XSS koruması, CSP | 2 (temel), 4 (Markdown ve dosya görüntüleme) |
| Shell injection koruması (Git) | 5 (temel `GitRunner` 4'te) |
| SSH key doğrulaması, scope'lu PAT | 5 (PAT altyapısı 2'de) |
| Protected branch | 7 (hook altyapısı 5'te) |
| Audit Log | 2 (temel + INSERT-only yetki), 9 (mühürleme, arayüz) |
| En az yetkili DB rolleri (`tayyar_app` / `tayyar_migrator`) | **1** |
| Docker ağ izolasyonu | **1** (base + dev override, `full` profilinde doğrulama), 5 (`gitint`), 10 (üretim sertleştirme) |
| Secret yönetimi | 1 (geliştirme ✅, `*_FILE` desteği), 10 (üretim) |
| Şifreli ve bağımsız yedekleme | 9–10 |
| Repository erişim izolasyonu | 4–5 |
