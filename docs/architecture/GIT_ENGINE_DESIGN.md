# Git Motoru Tasarımı

> **Durum:** Taslak v2 (mimari denetim sonrası, [ARCHITECTURE_REVIEW](ARCHITECTURE_REVIEW.md)) · **Tarih:** 2026-12-03 · **Hedef Git sürümü:** ≥ 2.45 (geliştirme makinesi: 2.54)
> İlgili: [SYSTEM_ARCHITECTURE](SYSTEM_ARCHITECTURE.md) · [SECURITY_ARCHITECTURE §6](SECURITY_ARCHITECTURE.md#6-git-erişim-güvenliği)

Git motoru yazılmaz. Platform, sunucudaki **native `git` binary'sini** güvenli bir şekilde sarmalar ([ADR-003](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-003)). Bu doküman GitModule'ün iç yapısını, storage düzenini, güvenli komut çalıştırma sözleşmesini, transport katmanlarını (HTTPS, SSH) ve hook mekanizmasını tanımlar.

---

## 1. Sorumluluk ayrımı

| Native Git'in işi | Platformun işi |
|---|---|
| Obje depolama, pack, delta, fsck | Repository ↔ disk yolu eşlemesi |
| `upload-pack` / `receive-pack` protokolü | Kimlik doğrulama, yetki, rate limit |
| Merge hesaplama (`merge-tree`), diff, log | Merge kuralları (onay, protected branch), CAS ile ref güncelleme |
| Hook çağırma | Hook içinde politika kararı (backend'e danışarak) |
| `maintenance` / `gc` | Zamanlama, kilitleme, izleme |

## 2. GitModule iç yapısı

```mermaid
flowchart TB
    subgraph GitModule
        direction TB
        runner["GitRunner<br/>spawn, allowlist, env, timeout,<br/>çıktı limiti, eşzamanlılık semaforu"]
        storage["RepoStorage<br/>UUID'den yol, init, trash, varlık kontrolü"]
        reader["GitReader<br/>refs, tree, blob, log, diff, compare"]
        writer["GitWriter<br/>branch/tag oluştur-sil, merge, squash<br/>(CAS update-ref)"]
        validate["GitInputValidator<br/>refname, sha, path, revision"]
        http["SmartHttpController<br/>info/refs, upload-pack, receive-pack"]
        hooks["InternalHookController<br/>/internal/hooks/pre-receive, post-receive"]
    end

    repoMod["RepositoryModule"] --> storage
    repoMod --> reader
    branchMod["BranchModule"] --> writer
    commitMod["CommitModule"] --> reader
    prMod["PullRequestModule"] --> writer
    reader --> validate
    writer --> validate
    reader --> runner
    writer --> runner
    storage --> runner
    http --> runner
    http --> policy["AccessPolicy (RbacModule)"]
    hooks --> bp["BranchProtectionService (BranchModule)"]
```

> **Kesinleşti (mimari denetim, 2026-12-03):** `SmartHttpController` ve `InternalHookController` yetki ve politika kararları için üst modüllere ihtiyaç duyar. Döngüsel bağımlılığı önlemek için bu iki controller `GitModule`'de değil, **`GitTransportModule`** içinde yer alır ([SYSTEM_ARCHITECTURE §5.2](SYSTEM_ARCHITECTURE.md#52-modül-sorumlulukları)). `GitModule` saf altyapı olarak kalır ve yetki bilmez. Smart HTTP `:3001/git/*` üzerinden, iç uçlar ayrı `:3101` listener'ı üzerinden sunulur ([ADR-027](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-027), [ADR-032](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-032)).

## 3. Storage düzeni

```text
/srv/git/                              (GIT_STORAGE_ROOT, volume; sahibi git:git, 0700)
  repositories/
    7f/2a/0193a3c0-...-6c1d7f2a.git/  (bare repo; ara dizinler = UUID'nin son 4 hex'i, ADR-014 revizyonu)
  trash/
    0193a3c0-...-6c1d7f2a.git/        (silinen repo, 30 gün; ADR-039)
  hooks/                               (platformun hook'ları; image ile gelir, salt okunur)
    pre-receive
    post-receive
  tmp/                                 (işlem başına geçici dizinler; repo burada hazırlanıp rename ile yerine konur)
  home/                                (Git süreçlerinin boş HOME dizini)
```

- **Yol, kullanıcı girdisinden asla türetilmez.** `RepoStorage.pathFor(id)` önce `id`'yi UUID regex'i ile doğrular, sonra yolu üretir ve `path.resolve` sonucunun `repositories/` altında olduğunu kontrol eder ([ADR-014](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-014)).
- Repository'nin yeniden adlandırılması ya da başka projeye taşınması **diskte hiçbir şeyi değiştirmez**, yalnızca DB güncellenir.
- İki seviyeli dizin yapısı, tek dizinde on binlerce girişin oluşmasını engeller. Repo kimlikleri UUIDv7 olduğundan ilk hex'ler zaman damgasıdır; ara dizinler bu yüzden **son** 4 hex'ten (rastgele kısım) alınır ([ADR-014](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-014) revizyonu).

### 3.1 Repository oluşturma

```text
git init --bare --template= --initial-branch=<default_branch> -- <tmp-yol>   # şablon yok: örnek hook ve dosya kopyalanmaz
git -C <yol> config core.hooksPath /srv/git/hooks
git -C <yol> config receive.fsckObjects true
git -C <yol> config transfer.fsckObjects true
git -C <yol> config receive.denyNonFastForwards false   # karar hook'ta, branch kuralına göre
git -C <yol> config receive.hideRefs refs/pull
git -C <yol> config uploadpack.allowFilter true          # partial clone
git -C <yol> config gc.auto 0                            # bakım zamanlanmış görevle yapılır
git -C <yol> config core.logAllRefUpdates true           # reflog (geri alma ve inceleme için)
```

Gerçek uygulamada `-C` yerine `GitRunner`'ın `cwd` ve `--git-dir` parametresi kullanılır. Yukarıdaki satırlar yalnızca anlatım içindir.

**README ile başlatma ([ADR-039](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-039)):** `hash-object -w --stdin` (README içeriği stdin'den) → `mktree -z` → `commit-tree <tree> -m "Initial commit"` (author kullanıcı, committer platform; kimlik ve tarih `GIT_AUTHOR_*` / `GIT_COMMITTER_*` ortam değişkenleriyle) → `update-ref refs/heads/<varsayılan> <yeni> 0000…` (CAS). Hazırlanan repo `tmp/`'den `repositories/…` yoluna tek `rename` ile taşınır; DB transaction'ı başarısız olursa dizin silinir.

## 4. GitRunner: güvenli komut çalıştırma

**Kural:** Kod tabanında `git`'i çalıştırmanın tek yolu `GitRunner`'dır. `child_process.exec`, `execSync`, `shell: true` ve şablon string ile komut oluşturma **yasaktır** (lint kuralı ve code review ile denetlenir). API'de `child_process` kullanan tek diğer dosya, yedekleme için `pg_dump`/`pg_restore`'u çalıştıran `maintenance/pg-tools.ts`'tir (ADR-050 uygulama notu).

### 4.1 Sözleşme (`run` Faz 4'te yazıldı; `stream` transport ile Faz 5'te)

```ts
interface GitRunOptions {
  repoId?: string;               // verilirse --git-dir RepoStorage'dan çözülür
  args: readonly string[];       // [subcommand, ...flags]; asla tek string değil
  stdin?: Readable | Buffer;
  timeoutMs?: number;            // varsayılan 30 sn (okuma), transport için ayrı
  maxOutputBytes?: number;       // varsayılan 10 MiB; aşılırsa süreç öldürülür
  signal?: AbortSignal;          // istemci bağlantıyı koparırsa süreç sonlanır
  extraEnv?: Record<string, string>; // yalnızca allowlist'teki anahtarlar (GIT_PROTOCOL, hook bağlamı)
}

interface GitRunner {
  run(opts: GitRunOptions): Promise<{ stdout: Buffer; stderr: string; exitCode: number }>;
  stream(opts: GitRunOptions): ChildProcess; // transport için; stdout pipe edilir
}
```

### 4.2 Zorunlu davranışlar

| # | Kural | Neden |
|---|---|---|
| 1 | `spawn(GIT_BINARY, args, { shell: false })`, binary mutlak yol ile çağrılır | Shell enjeksiyonu imkânsız olur, `PATH` manipülasyonu etkisiz kalır |
| 2 | `args[0]` **alt komut allowlist'inde** olmalıdır: `init, config, rev-parse, rev-list, for-each-ref, show-ref, symbolic-ref, ls-tree, cat-file, log, diff, diff-tree, merge-base, merge-tree, hash-object, mktree, commit-tree, update-ref, tag, check-ref-format, upload-pack, receive-pack, archive, count-objects, fsck, maintenance, bundle, pack-objects` (`hash-object` ve `mktree` README ile başlatma için, [ADR-039](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-039); `pack-objects` yalnızca şablonun son ağacını yeni repoya kopyalamak için, [ADR-065](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-065) §4) (`upload-archive` bilinçli olarak yoktur, [ADR-033](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-033)) | Beklenmeyen alt komutlar (`daemon`, `fetch` vb.) engellenir |
| 3 | Kullanıcıdan gelen her revizyon ve ref değeri `--end-of-options` sonrasına, her dosya yolu `--` sonrasına yazılır | `-` ile başlayan değerin flag olarak yorumlanması engellenir (ör. `--output=/etc/...`). **Doğrulandı (Git 2.54, 2026-12-03):** `rev-parse, log, ls-tree, diff, diff-tree, cat-file, for-each-ref, merge-tree, merge-base, rev-list, archive` `--end-of-options`'ı destekliyor. `log --end-of-options --output=/tmp/x` hata verdi ve dosya oluşmadı. Bu kontrol CI'da Git sürümü değiştiğinde tekrar çalışır. |
| 3a | `cat-file --batch` / `--batch-check`'e (satır tabanlı protokol) yalnızca **tam OID** yazılır. `<rev>:<path>` ifadesi veya kullanıcı girdisi yazılmaz. | Girdideki satır sonu, ikinci bir isteği enjekte edebilir |
| 4 | Temiz ortam: `env` sıfırdan oluşturulur: `PATH=/usr/bin:/bin`, `HOME=<boş dizin>`, `LC_ALL=C`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_TERMINAL_PROMPT=0`, `GIT_LITERAL_PATHSPECS=1`, `GIT_NO_REPLACE_OBJECTS=1`, `GIT_ATTR_NOSYSTEM=1` | Kullanıcı/sistem config'i, pathspec büyüsü ve replace objeleri devre dışı kalır |
| 5 | Ek koruma bayrakları: `-c core.fsmonitor=false -c protocol.allow=never -c core.sshCommand=false -c uploadpack.allowAnySHA1InWant=false` (alt komuta göre) | Dış süreç ve ağ erişimi engellenir |
| 6 | `--no-ext-diff --no-textconv --no-color` (diff/log) | Repo içi `.gitattributes` ile harici program çalıştırılamaz |
| 7 | Zaman aşımı → `SIGTERM`, 2 sn sonra `SIGKILL` | Takılı süreçler birikmez |
| 8 | Çıktı limiti aşılırsa süreç öldürülür ve `GitOutputTooLargeError` döner | Bellek tükenmesi engellenir |
| 9 | Global semafor (ör. `GIT_MAX_CONCURRENCY=16`), transport ve okuma için ayrı havuzlar | DoS etkisi sınırlanır |
| 10 | stderr loglanırken kısaltılır (ilk 4 KB) ve kullanıcıya ham haliyle **gösterilmez**. Kullanıcıya eşlenmiş hata kodu döner. | Bilgi sızıntısı engellenir |

## 5. Girdi doğrulama

| Girdi | Kural |
|---|---|
| Object ID | `^[0-9a-f]{40}$` (SHA-1) veya `^[0-9a-f]{64}$` (SHA-256). Kısaltılmış SHA yalnızca UI'da kabul edilir ve `rev-parse --verify --end-of-options <x>^{commit}` ile tam SHA'ya çözülür. |
| Branch / tag adı | Uzunluk ≤ 255, `-` ile başlayamaz, kontrol karakteri, `..`, `@{`, `\`, `~^:?*[` ve boşluk içeremez. Ek olarak `git check-ref-format --branch` ile kesin doğrulama yapılır. |
| Revizyon ifadesi | API yalnızca **branch adı, tag adı veya tam SHA** kabul eder. `HEAD~3`, `main^{tree}` gibi ifadeler dışarıdan kabul edilmez. |
| Dosya yolu | UTF-8, NUL içermez, `/` ile başlamaz, `..` bileşeni içermez, ≤ 4096 bayt. `--` sonrasında ve `GIT_LITERAL_PATHSPECS=1` ile geçirilir. |
| Repository slug'ı ve namespace (kullanıcı adı / proje slug'ı) | `^[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?$`, `.git` ile bitemez, rezerve adlar yasaktır. Yalnızca DB aramasında kullanılır, yolda kullanılmaz. |

Doğrulama `GitInputValidator` içinde yapılır ve fuzz testleriyle kapsanır.

## 6. Okuma operasyonları

| Operasyon | Komut (özet) | Not |
|---|---|---|
| Branch / tag listesi | `for-each-ref --format=%(refname)%00%(objectname)%00%(committerdate:unix) refs/heads refs/tags` | `%00` ayraçlı. Sayfalama uygulama tarafında yapılır. |
| Ref çözümleme | `rev-parse --verify --end-of-options <ref>^{commit}` | |
| Dizin içeriği | `ls-tree -z --long <commit> -- <path>` ile yolun kaydı (tür ve OID), ardından `ls-tree -z --long <tree-oid>` | `-z` ile güvenli ayrıştırma. `<rev>:<path>` ifadesi kullanılmaz; kullanıcı yolu yalnızca `--` sonrasında ve `GIT_LITERAL_PATHSPECS=1` ile geçer. |
| Dosya içeriği | `cat-file --batch` (uzun ömürlü süreç, istek başı) veya `cat-file blob <sha>` | Boyut önce `cat-file -s` ile kontrol edilir. Büyük/ikili dosya gösterilmez. |
| README | Dizin listesinden `README*` bul (önce `.md`), ardından `cat-file blob` | Markdown web'de `react-markdown` + `rehype-sanitize` ile render edilir, ham HTML çalışmaz ([ADR-039](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-039)) |
| Commit geçmişi | `log -z --format=<alanlar %x00 ile> --max-count=N --skip=M <sha> -- [path]` | Sayfalama: `skip` yerine son SHA ile cursor kullanılması tercih edilir |
| Commit detayı ve diff | `show` yerine `diff-tree -r -z --numstat --find-renames <parent> <sha>` + `diff --no-ext-diff --no-textconv -U3 <parent> <sha> -- <path>` | Dosya başına diff istenerek limit uygulanır |
| Branch karşılaştırma | `merge-base <a> <b>` + `rev-list --count`, `diff <base>...<head>` | PR ekranı |
| Arşiv indirme | `-c tar.tar.gz.command="git archive gzip" archive --format=zip\|tar.gz --prefix=<repo>-<ref>/ --end-of-options <sha>` | Zaman ve boyut limiti uygulanır. Repo içi `export-subst` özniteliği pahalı genişletmeye yol açabilir, bu yüzden aynı repo için eşzamanlı arşiv sayısı 1 ile sınırlanır ve sonuç (`sha`, biçim ve önek bazlı) 1 saat önbelleğe alınır. Çıktı belleğe değil, önbellek dizinindeki geçici dosyaya yazılır ([ADR-044](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-044) §8). |
| CI kaynak kodu (Faz 12) | `archive --format=tar --end-of-options <sha>` | Runner `git` çalıştırmaz; API işin commit'ini (kiralanan işe bağlı, tam OID) tar akışı olarak verir, runner konteynere yükler ([ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060) §5). Arşiv havuzu ve zaman/boyut sınırı aynıdır; önbelleğe alınmaz. |
| Kod araması dizini (Faz 17) | `ls-tree -r -z --long --end-of-options <sha>`; içerik `cat-file --batch` (stdin'de yalnızca `ls-tree`'den gelen OID'ler), boyut `cat-file --batch-check` | Yalnızca varsayılan dal; ağaç dizindeki blob OID'leriyle karşılaştırılır, yalnızca değişen dosyalar okunur (zorla push dahil tek yol). Boyut `ls-tree --long`'dan okunur, sınırı aşan blob hiç okunmaz ([ADR-068](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-068) §3). Arama sorgusu Git'e gitmez: dizinden PostgreSQL ile yapılır. |
| Blame (Faz 18) | `blame --porcelain --no-textconv --ignore-revs-file= <commit-oid> -- <path>` | Revizyon her zaman `rev-parse` ile çözülmüş OID (kullanıcının ref'i komuta gitmez; `blame`, `--end-of-options`'tan sonra `--` kabul etmez). Yalnızca metin dosyası, 1 MiB / 5.000 satır, 10 sn süre sınırı; sonuç commit OID + yol anahtarıyla bellekte önbelleklenir ([ADR-069](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-069)). |
| Kod sahipleri (Faz 21) | `diff --name-only -z --no-renames --no-ext-diff --no-textconv --end-of-options <base> <head>`; CODEOWNERS için `ls-tree` + `cat-file` (hedef dalın OID'i) | Yeniden adlandırma izlenmez, taşınan dosya eski ve yeni yoluyla sayılır; en çok 3.000 yol ve 8 MiB çıktı, fazlası "denetlenemedi". Ayrıştırılmış dosya commit OID'ine, değişen yollar base/head çiftine göre bellekte önbelleklenir ([ADR-073](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-073)). |
| Dosyaya git (Faz 17) | `ls-tree -r -z --name-only --end-of-options <sha>` | En çok 100.000 yol; commit OID'ine göre kısa süreli bellek önbelleği ([ADR-068](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-068) §8). |

## 7. Yazma operasyonları

Bare repository'de **çalışma ağacı (worktree) kullanılmaz**. Tüm yazmalar düşük seviye komutlarla yapılır.

| Operasyon | Yöntem |
|---|---|
| Branch oluştur | `update-ref refs/heads/<ad> <sha> 0000…0` (yoksa oluştur) |
| Branch sil | `update-ref -d refs/heads/<ad> <beklenen-sha>` |
| Tag (annotated) | `mktag` yerine `tag -a -F - --end-of-options <ad> <sha>` (mesaj stdin'den; tagger kimliği ve zamanı `GIT_COMMITTER_NAME/EMAIL/DATE` ile verilir: işlemi yapan kullanıcı, [ADR-044](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-044) §3) |
| Merge (merge commit) | 1) `merge-tree --write-tree --messages <base> <head>` → tree OID veya çakışma listesi. 2) `commit-tree <tree> -p <base> -p <head> -m <mesaj>`. 3) `update-ref refs/heads/<hedef> <yeni> <eski>` |
| Squash | `merge-tree --write-tree` ile aynı tree, ardından `commit-tree <tree> -p <base>` (tek parent) |
| Web'den dosya değişikliği ([ADR-067](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-067)) | 1) Her yeni içerik `hash-object -w --stdin`. 2) Değişen yollardaki ağaçlar alttan üste: `ls-tree -z <ağaç>` → girişleri değiştir → `mktree -z`; değişmeyen girişlerin kipi korunur, symlink/submodule yolları değiştirilemez. 3) `commit-tree <ağaç> -p <uç>` (boş repoda ebeveynsiz). 4) Secret taraması yeni commit üzerinde, sonra `update-ref refs/heads/<dal> <yeni> <beklenen>`. Yeni alt komut yok |
| Rebase | Kapsam dışı. `git replay` deneysel olduğu için ileride değerlendirilecek. |

**Eşzamanlılık:** Yazma işlemleri `pg_advisory_xact_lock(repoId)` altında yapılır. `update-ref` çağrısı her zaman **beklenen eski değerle** (compare-and-swap) yapılır. Arada bir push olduysa işlem `REF_CHANGED` hatasıyla reddedilir ve kullanıcı yeniden dener.

**Web commit'i ve kancalar:** Platformun kendi `update-ref`'i pre-receive kancasından geçmez. Bu yüzden web'den gelen dosya değişikliklerinde dal kuralları, dal koruması ve secret taraması push'taki fonksiyonlarla uygulama içinde, `update-ref`'ten önce yapılır; sonrası (CI, Pages, PR ucu, bildirim) push'la aynı `RefUpdatesService` akışıdır. Editör açıldığından beri dal ilerlediyse yalnızca aynı dosyalar değiştiğinde reddedilir (`file_changed`), değilse değişiklik güncel ağacın üstüne kurulur ([ADR-067](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-067) §5).

**Commit kimliği:** Platform tarafından üretilen commit'lerde `author` merge eden (web'den düzenlemede düzenleyen) kullanıcıdır. `committer` platform kimliğidir (`Tayyar <noreply@…>`). İmzalama (GPG/SSH signing) ileride ADR ile değerlendirilecek.

## 8. Transport katmanları

### 8.1 HTTPS: Smart HTTP ([ADR-012](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-012))

NestJS'te üç endpoint bulunur. `git http-backend` CGI yerine `upload-pack` ve `receive-pack` doğrudan `--stateless-rpc` ile çalıştırılır. Tablodaki yollar **istemcinin gördüğü public yollardır**. Nginx (geliştirmede Next.js) bunları API'nin global `/api` prefix'i dışında tutulan `/git/<ns>/<r>.git/...` rotalarına eşler. Bu üç desen dışındaki her `*.git/*` isteği 404 döner, dumb HTTP yoktur ([ADR-032](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-032)).

| İstek | Yetki | Çalıştırılan |
|---|---|---|
| `GET /<ns>/<r>.git/info/refs?service=git-upload-pack` | `repository.read` + scope `repository:read` | `upload-pack --stateless-rpc --advertise-refs <yol>` |
| `POST /<ns>/<r>.git/git-upload-pack` | aynı | `upload-pack --stateless-rpc <yol>` |
| `GET /<ns>/<r>.git/info/refs?service=git-receive-pack` | `repository.push` + scope `repository:write` | `receive-pack --stateless-rpc --advertise-refs <yol>` |
| `POST /<ns>/<r>.git/git-receive-pack` | aynı | `receive-pack --stateless-rpc <yol>` (hook ortamı ile) |

- Kimlik doğrulama: `Authorization: Basic base64(kullanıcı:PAT)`. Kimlik yoksa `401` + `WWW-Authenticate: Basic realm="Tayyar"` döner. Yetkisiz veya var olmayan repo için **aynı** yanıt verilir (repo varlığı sızdırılmaz).
- `Git-Protocol` header'ı yalnızca `version=2` değeri için `GIT_PROTOCOL` env'ine aktarılır.
- Gövde gzip ise (`Content-Encoding: gzip`) stream olarak açılır, sıkıştırılmış ve açılmış boyut için ayrı limit uygulanır.
- Nginx tarafında bu path'ler için `proxy_buffering off`, `proxy_request_buffering off`, uzun `proxy_read_timeout` ve `client_max_body_size` (ör. 2 GiB) ayarlanır.

### 8.2 SSH: OpenSSH + forced command ([ADR-013](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-013))

```text
sshd_config (git-ssh container)
  Port 22                                                    # container içi; host portu Q7
  HostKey /etc/tayyar-ssh/hostkeys/ssh_host_ed25519_key         # kalıcı secret volume
  HostKey /etc/tayyar-ssh/hostkeys/ssh_host_rsa_key             # rsa-4096, eski istemciler için
  PasswordAuthentication no
  KbdInteractiveAuthentication no
  PubkeyAuthentication yes
  PermitRootLogin no
  AllowUsers git
  AuthorizedKeysFile none
  AuthorizedKeysCommand /usr/local/bin/tayyar-keys %f      # fingerprint ile iç API :3101'e sorar
  AuthorizedKeysCommandUser tayyar-keys                      # ayrı, yetkisiz kullanıcı
  AcceptEnv GIT_PROTOCOL                                  # protokol v2 için tek izinli değişken
  PermitTTY no
  AllowTcpForwarding no
  AllowStreamLocalForwarding no
  X11Forwarding no
  AllowAgentForwarding no
  PermitTunnel no
  PermitUserEnvironment no
  LoginGraceTime 20
  MaxStartups 20:50:100                                   # bağlantı seli koruması
  MaxAuthTries 3
```

`tayyar-keys` şu formatta yanıt döner: `restrict,command="/usr/local/bin/tayyar-serve <keyId>" ssh-ed25519 AAAA…`. Key bulunamazsa, sahibi `ACTIVE` değilse veya iç API'ye ulaşılamazsa **boş** döner ve giriş reddedilir.

`tayyar-serve` (`apps/git-ssh` içinde küçük bir program) şu adımları izler:

1. `SSH_ORIGINAL_COMMAND`'ı **shell kullanmadan** ayrıştırır. Yalnızca `git-upload-pack '<ns>/<r>.git'` ve `git-receive-pack '<ns>/<r>.git'` desenlerini kabul eder (katı regex, tek tırnaklı tek argüman). `git-upload-archive` kabul edilmez ([ADR-033](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-033)).
2. İç API'ye (`:3101`) `POST /internal/git/authorize {keyId, service, path}` çağrısı yapar (SSH yetkilendirme token'ı ile). Yanıt olarak `repoId`, `userId` ve kısa ömürlü bir hook token'ı alır.
3. `execve` ile `git-upload-pack` / `git-receive-pack` çalıştırılır. Yol, `repoId`'den üretilir. Ortam §4.2'deki gibi temizlenir. `GIT_PROTOCOL` yalnızca `version=2` ise aktarılır. Hook bağlamı (`TAYYAR_HOOK_TOKEN`, `TAYYAR_REPO_ID`, `TAYYAR_USER_ID`, `TAYYAR_INTERNAL_API=http://api:3101`) eklenir.

**Ortak imaj kuralı:** `git-ssh` ve `api` aynı base image'dan (aynı Git sürümü, aynı `git` UID'si) üretilir. Hook script'leri iki imajda da aynı dosyadır.

### 8.3 Ortak yetki noktası

HTTP, SSH ve hook katmanlarının üçü de `AccessPolicy.can(user, action, repository)` fonksiyonunu çağırır. Yetki mantığı tek yerde tutulur.

## 9. Hook mekanizması

```mermaid
sequenceDiagram
    autonumber
    participant RP as git receive-pack
    participant PR as pre-receive (platform hook)
    participant API as InternalHookController
    participant BP as BranchProtectionService
    participant PO as post-receive

    RP->>PR: stdin: eski-sha yeni-sha ref satırları (quarantine ortamında)
    PR->>PR: her ref için force push mu? (merge-base --is-ancestor eski yeni)
    PR->>API: POST /internal/hooks/pre-receive {repoId, userId, updates[], forced[]} + hook token
    API->>BP: kurallar: push izni, protected, force, silme, PR zorunluluğu
    BP-->>API: izin / ret ve mesaj
    API-->>PR: {allow: false, message}
    PR-->>RP: exit 1, mesaj stderr ile istemciye gider
    Note over RP: ret yoksa objeler kalıcı hale gelir ve ref'ler güncellenir
    RP->>PO: stdin: güncellenen ref'ler
    PO->>API: POST /internal/hooks/post-receive
    API->>API: audit git.push, repository.pushed event, pushed_at, is_empty=false
```

- Hook'lar küçük, harici bağımlılığı olmayan **Node script'leridir**. Node her iki imajda da zaten bulunur, ayrıca `curl` gerekmez. Mantık backend'dedir, hook yalnızca bilgi taşır.
- **Hook nerede çalışır:** HTTP push'ta `api` container'ında, `receive-pack`'in alt süreci olarak çalışır ve `http://127.0.0.1:3101`'e bağlanır. SSH push'ta `git-ssh` container'ında çalışır ve `http://api:3101`'e (`gitint` ağı) bağlanır.
- **Secret taraması ([ADR-064](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-064)):** dal korumasından sonra API, karantina ortamında `git log -p -U0 <yeni uçlar> --not --all` ile yalnızca bu push'un getirdiği commit'lerin eklenen satırlarını tarar (30 sn, 64 MB). Bulguda push Türkçe ve maskeli mesajla reddedilir.
- **Şablondan repo ([ADR-065](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-065) §4):** yeni repo `tmp/` altında hazırlanırken şablon reposunda `rev-parse <dal>^{tree}`, `rev-list --objects --disk-usage` (en fazla 200 MB) ve `rev-list --objects --no-object-names` çalışır. Yalnızca bu nesneler `pack-objects` ile yeni reponun `objects/pack` dizinine yazılır, ardından yeni repoda `commit-tree` (ebeveynsiz) ve `update-ref` (yalnızca oluşturma) yapılır. Şablonun geçmişi taşınmaz. Repo, ADR-039 §1'deki gibi tek bir `rename` ile yerine konur.
- **Yazma dondurma ve disk:** pre-receive, `write_freeze` bayrağı açıksa (yedekleme) veya storage boş alanı eşiğin altındaysa push'u açıklayıcı mesajla reddeder.
- **Quarantine:** `pre-receive` sırasında yeni objeler geçici dizindedir. Force push tespiti (`merge-base --is-ancestor`) bu nedenle hook içinde, Git'in verdiği ortamla yapılır ve sonuç API'ye gönderilir.
- Hook token'ı: HMAC imzalı, `repoId + userId + exp (≤ 10 dk)` içerir. API yalnızca bu token ile `/internal/hooks/*` uçlarına erişime izin verir. `/internal/*` yalnızca `:3101` listener'ında vardır, public `:3001`'de **hiç tanımlı değildir** ([ADR-027](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-027)).
- Web arayüzünden yapılan merge'lerde hook çalışmaz (`update-ref` doğrudan kullanılır). Kontroller `MergeabilityService` içinde yapılır ve aynı `BranchProtectionService` kullanılır. post-receive'in yan etkileri (audit `git.push`, `repository.pushed` event'i, `pushed_at`) merge servisi tarafından **aynı ortak fonksiyonla** tetiklenir. Böylece web merge'leri ile push'lar aynı izi bırakır.
- Backend erişilemezse hook **reddeder** (fail closed).
- **Branch koruma (Faz 7, [ADR-043](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-043) §4):** pre-receive her `refs/heads/*` güncellemesini işlem türüne ayırır (oluşturma, ilerletme, force push, silme) ve hedefe uyan kuralların birleşimiyle karar verir. Force tespiti quarantine ortamında `merge-base --is-ancestor` ile API tarafında yapılır. Branch API'si (`POST`/`DELETE …/branches`) ve web merge'ü aynı servisi kullanır. Kimse kuralı atlayamaz.

## 10. Performans ve limitler

Aşağıdakiler başlangıç değerleridir ve yapılandırılabilir.

| Limit | Değer |
|---|---|
| Push boyutu (`receive.maxInputSize`, Nginx `client_max_body_size`) | 2 GiB |
| Tek dosya görüntüleme | 1 MiB (üzeri "ham indir" bağlantısı) |
| Diff: dosya sayısı / dosya başı satır | 300 dosya / 5.000 satır (üzeri özetlenir) |
| Okuma komutu zaman aşımı | 30 sn |
| Transport zaman aşımı (hareketsizlik) | 10 dk |
| Eşzamanlı Git süreci | 16 (transport: 8, okuma: 8) |
| Ref başına log sayfası | 50 commit |

İleride ihtiyaç ölçülürse: commit metadata ve ref listesi için Redis cache (anahtar `repoId:refsHash`), `cat-file --batch` süreç havuzu, commit-graph dosyaları.

## 11. Bakım ve yedekleme

- **Bakım:** Zamanlanmış görev ile her repo için `git maintenance run --task=gc --task=commit-graph --task=pack-refs` çalıştırılır (`gc.auto=0` olduğundan otomatik tetiklenmez). Aynı repo üzerinde aynı anda tek bakım yapılır. Push sonrası otomatik bakım da kapalıdır (`receive.autogc=false`, [ADR-076](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-076)). **Uygulama (2026-12-23, [ADR-081](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-081)):** her gece (`REPO_MAINTENANCE_HOUR_UTC`, varsayılan 00 UTC = 03:00 İstanbul) bir iş repoları sırayla dolaşır; `git count-objects -v` gevşek nesne ya da ikiden çok paket gösteriyorsa bakımı çalıştırır, yoksa atlar. Repo başına süre sınırı 15 dakikadır; hata o repoyu atlar, iş sürer. Sonuç `maintenance_runs` (`repo_maintenance`) ve Yönetim → Bakım'da görünür; yönetici elle de başlatabilir.
- **Bütünlük:** Haftalık `git fsck --no-dangling` örneklemesi yapılır ve hatalar alarm üretir. Örnek, kimlik sırasındaki 25 repoluk bir penceredir ve her hafta kayar (25 ya da daha az repo varsa hepsi); elle başlatılan kontrol bütün repolara bakar. Bozuk repo `repo_integrity` alarmını (kritik) açar; sonraki temiz kontrol kapatır (`repo_fsck`, ADR-081).
- **Yedek tutarlılığı:** Yazma dondurma → FS snapshot + DB restore point → dondurmayı kaldırma prosedürü uygulanır ([SECURITY_ARCHITECTURE §11](SECURITY_ARCHITECTURE.md#11-yedekleme), [ADR-034](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-034)). Snapshot alınamayan ortamlarda (ör. geliştirme) repo başına `git bundle create --all` kullanılır. Çalışan repo dizini snapshot olmadan kopyalanmaz. Geri yüklemeden sonra uzlaştırma işi çalışır: ref'ler doğruluk kaynağıdır.
- **Bakım ve yedek çakışması:** Bakım (`gc`/repack) ile yedekleme aynı anda çalışmaz. Uygulama (ADR-081): bakım ve bütünlük kontrolü tek bir kilidi paylaşır (aynı anda biri); ikisi de her repodan önce yedeğin yazma dondurma dosyasına bakar, dosya varsa durur ve kalanını ertesi geceye bırakır. Yedek komut satırından çalıştığı için ortak scheduler kilidi yerine bu dosya kullanılır.
- **Silinen repo:** `trash/<uuid>.git` altına taşınır; 30 gün içinde `ADMIN` geri yükleyebilir, sonra saatlik iş dizini ve DB satırını kalıcı siler ([ADR-039](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-039)). 1 saatten eski `tmp/` girişleri de aynı işte silinir.

## 12. Hata durumları

| Durum | Davranış |
|---|---|
| Repo DB'de var, diskte yok | `REPOSITORY_STORAGE_MISSING` (500), alarm, audit |
| Diskte var, DB'de yok (yetim) | Temizlik görevi `trash/` altına taşır |
| `update-ref` CAS hatası | `409 REF_CHANGED`, kullanıcı yeniden dener |
| Merge çakışması | `409 MERGE_CONFLICT` ve çakışan dosya listesi (`merge-tree --messages` çıktısından) |
| Zaman aşımı / limit | `504 GIT_TIMEOUT` / `413 GIT_OUTPUT_TOO_LARGE` |
| Hook backend'e ulaşamıyor | Push reddedilir ("platform geçici olarak kullanılamıyor") |

## 13. Test stratejisi

- **Gerçek Git ile entegrasyon testleri:** Her test geçici bir `GIT_STORAGE_ROOT` dizininde gerçek bare repo oluşturur, fixture commit'ler `commit-tree` ile hazırlanır. Mock kullanılmaz.
- **Transport testleri:** Gerçek `git clone` / `git push` istemcisi, test sunucusuna (HTTP) karşı çalıştırılır. SSH testleri container içinde yapılır.
- **Güvenlik testleri:** `-` ile başlayan ref ve path'ler, `--upload-pack=`, `$(...)`, `;`, NUL, `..`, aşırı uzun girdiler, symlink içeren repo, `.gitattributes` ile `diff=` / `filter=` sürücü tanımlayan repo, büyük blob, zip-bomb pack.
- **Fuzz:** `GitInputValidator` için özellik tabanlı testler (geçerli kabul edilen her ref `check-ref-format` ile de geçerli olmalı).
