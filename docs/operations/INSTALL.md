# Kurulum, Güncelleme ve Secret Rotasyonu (Üretim)

Faz 10 üretim kurulumu. Kararların gerekçesi: [ADR-056](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-056). Yedek, geri yükleme, uzlaştırma ve alarmlar: [RUNBOOK.md](RUNBOOK.md). Felaket kurtarma: [DISASTER_RECOVERY.md](DISASTER_RECOVERY.md).

Bu kılavuz yerel staging ortamında (Faz 10 test raporu) ve 2026-12-16'da **boş bir Ubuntu 24.04 sunucusunda** (systemd, Docker'ın kendi deposundan Docker Engine) harfiyen uygulanarak denendi: kurulum, güvenlik duvarı, systemd yedeği, `chattr`, güncelleme ve ikinci boş sunucuya felaket kurtarma ([INSTALL_REHEARSAL_2026-12](../development/INSTALL_REHEARSAL_2026-12.md)). Prova sunucusu Docker Desktop'ın Linux sanal makinesinde ayrıcalıklı bir kaptı (arm64); şirket ağı, DNS, gerçek sertifika ve relay yerine benzerleri kullanıldı. Yalnızca bunlara bağlı adımlar **"şirket ağında doğrulanacak"** diye işaretli.

## 0. Kısaca

| Yer | İçerik | Sahibi / izin |
|---|---|---|
| `/opt/tayyar` | Sürüm etiketli Git checkout (`git checkout v1.0.0`) | root, `0755` |
| `/etc/tayyar/tayyar.env` | Ayarlar (secret yok) | root, `0640` |
| `/etc/tayyar/secrets/` | Secret dosyaları | root, dizin `0700`, dosyalar `0644` |
| `/etc/tayyar/tls/` | Sertifika zinciri ve anahtar | root, dizin `0700`, dosyalar `0644` |
| `/var/lib/tayyar/audit/` | Audit çapa dosyası (`anchors.jsonl`) | `10001:10001`, `0700` |
| `/var/backups/tayyar/` | Şifreli yedekler | `10001:10001`, `0700` |

Secret dosyalarının `0644` olmasının nedeni: Compose dosyaları olduğu gibi bağlar ve konteynerler root olmayan kullanıcılarla çalışır (PostgreSQL 70, Nginx 101, uygulama 10001). Dosyaları koruyan, `0700` olan üst dizindir.

Bu belgede kısalık için:

```bash
dc() { docker compose -p tayyar --env-file /etc/tayyar/tayyar.env -f /opt/tayyar/docker-compose.prod.yml "$@"; }
TAYYAR_VERSION=$(. /etc/tayyar/tayyar.env; echo "$TAYYAR_VERSION")     # imaj etiketi
```

## 1. Önkoşullar

- Linux sunucu (x86_64 veya arm64), Docker Engine 27+ ve Compose v2.24+. Saat eşitlemesi açık (TOTP 30 saniyelik pencere kullanır).
- Şirket ağından veya VPN'den erişilen bir IP, bir DNS adı (ör. `git.sirket.local`) ve bu ad için sertifika (şirket CA'sı veya kurumsal sertifika).
- SMTP relay adresi (TLS'li; STARTTLS 587 veya 465).
- Disk: Git storage ve PostgreSQL için ayrı izlenen bir bölüm önerilir. Disk %80'de uyarı, %90'da kritik alarm gelir.
- Sunucuda Node.js gerekmez; yardımcı komutlar API imajının içindeki Node ile çalıştırılır (aşağıda).

## 2. Dizinler ve checkout

```bash
git clone <şirket Git sunucusundaki depo> /opt/tayyar
cd /opt/tayyar && git checkout v1.0.0            # sürüm etiketi (ilki canlıya çıkışta oluşturulur)
install -d -m 0700 /etc/tayyar/secrets /etc/tayyar/tls
install -d -m 0700 -o 10001 -g 10001 /var/lib/tayyar/audit /var/backups/tayyar
install -m 0640 infrastructure/production/tayyar.env.example /etc/tayyar/tayyar.env
```

`/etc/tayyar/tayyar.env` dosyasını doldurun: `TAYYAR_VERSION` (sürüm etiketi), `APP_ORIGINS` (kullanıcıların açtığı adres, tam olarak), `GIT_SSH_URL`, SMTP ayarları, gerekiyorsa `NGINX_ALLOWLIST`. Dosyada secret yoktur.

## 3. Güvenlik duvarı

Erişim kısıtı ağ düzeyindedir (ADR-056 §3). Docker yayınladığı portları kendi zincirleriyle açar ve `INPUT` zincirindeki (ufw, firewalld) kurallar bu portlara **uygulanmaz**. Bu yüzden kurallar Docker'ın bunun için ayırdığı `DOCKER-USER` zincirine yazılır.

Yayınlanan portlar: 443 (HTTPS), 80 (yalnızca HTTPS'e yönlendirir), 2222 (Git SSH). PostgreSQL ve iç API hiçbir porta yayınlanmaz.

Kurallar `infrastructure/firewall/tayyar-firewall.sh`'tedir (her kuralın gerekçesi betikte). `iptables` kuralları yeniden başlatmada kaybolur. Bu yüzden betiği bir systemd birimi her açılışta **Docker başlamadan önce** çalıştırır; yayınlanan portlar hiçbir an kuralsız açık kalmaz. Docker, bulduğu `DOCKER-USER` zincirine dokunmaz. Ayarlar bozuksa betik hiçbir kuralı değiştirmeden reddeder ve Docker başlamaz: sistem korumasız açılmaktansa kapalı kalır.

```bash
install -m 0644 infrastructure/firewall/firewall.env.example /etc/tayyar/firewall.env
# /etc/tayyar/firewall.env: EXT (dış arayüz), ALLOW (şirket ve VPN ağları),
# RELAY ve RELAY_PORT (SMTP relay'i), gerekiyorsa CI_PROXY (CI vekili, ADRES:PORT)
cp infrastructure/systemd/tayyar-firewall.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now tayyar-firewall.service
iptables -S DOCKER-USER                   # kontrol
```

Kurallar özetle:

1. Yayınlanan portlara yalnızca `ALLOW` ağları erişir.
2. SMTP çıkış ağı (`tayyar-smtp`) yalnızca relay'e çıkar.
3. Dışa açık ağ (`tayyar-edge`: Nginx, git-ssh) bağlantı alır, başlatmaz.
4. CI işleri (`tayyar-ci`) internete çıkar; özel ağlara, link-local/metadata adreslerine ve sunucunun kendisine çıkamaz. Kurumsal vekil iç ağdaysa (`CI_HTTP_PROXY`) yalnızca ona izin verilir (`CI_PROXY`).

Ayar değişikliğinden sonra `systemctl restart tayyar-firewall` yeterlidir. Docker'ı yeniden başlatmanız gerekmez; betik zinciri baştan kurar.

Prova sunucusunda (2026-12-16) bu birimle şunlar denendi:

- Yeniden başlatmadan sonra kurallar Docker'dan önce geldi.
- `systemctl restart docker` kuralları silmedi.
- Bozuk bir `ALLOW` satırı (içine kabuk komutu yazılmış) çalıştırılmadan reddedildi ve Docker başlamadı.

Trafiğe etkisi ölçüldü:

- İzinli adres ve SSH erişti; listede olmayan adres zaman aşımına uğradı.
- API yalnızca relay'in portuna çıkabildi; relay'in başka portu ve internet kapalıydı.
- Nginx dışarıya bağlantı başlatamadı.
- CI işi npm kayıt defterine ulaştı; relay'e (özel ağ), sunucunun kendisine ve metadata adresine ulaşamadı.
- İmaj derlemesi ve duman testi kurallar açıkken çalıştı.

**Şirket ağında doğrulanacak:** aynı denemeler gerçek şirket ve VPN aralıklarıyla.

IPv6 açıksa aynı kurallar `ip6tables` ile yazılmalıdır; betik yalnızca IPv4'ü kapsar. Docker köprü ağlarında IPv6 varsayılan olarak kapalıdır.

Doğrulama:

- Şirket ağı dışındaki bir adresten `curl -m 5 https://git.sirket.local` zaman aşımına uğramalı; içeriden çalışmalı.
- `docker compose exec`'le değil, API'nin kendi denemesiyle: yönetim panelinde **E-posta → Test e-postası** gitmeli. Relay dışı bir adrese bağlantı `ETIMEDOUT` vermeli (örnek: relay'i geçici olarak yanlış IP'ye çevirip test e-postası; sonra geri alın).

İkinci savunma hattı (isteğe bağlı): `infrastructure/nginx/allowlist.example.conf`'u kopyalayın, ağları yazın, `NGINX_ALLOWLIST=/etc/tayyar/allowlist.conf`. Liste dışındaki istemci `403` alır.

## 4. İmajlar

Kayıt defteri yok; imajlar sunucuda derlenir (ADR-056 §10). Temel imajlar digest ile sabittir.

```bash
cd /opt/tayyar && dc build
```

## 5. Secret'lar ve sertifika

Secret dosyalarını oluşturun (API imajındaki Node ile; dosyalar varsa dokunulmaz, ikinci çalıştırma hiçbir anahtarı değiştirmez):

```bash
docker run --rm --user 0 --network none \
  -v /opt/tayyar/scripts:/s:ro -v /etc/tayyar/secrets:/out \
  --entrypoint node tayyar/api:"$(. /etc/tayyar/tayyar.env; echo "$TAYYAR_VERSION")" \
  /s/deploy.mjs secrets --dir /out --db tayyar
```

Oluşanlar: PostgreSQL parolaları ve bağlantı adresleri, `mfa_encryption_key`, `git_ssh_internal_token`, `ci_runner_token` (API ile CI çalıştırıcısı arasında), `backup_encryption_key`, boş `smtp_password` ve boş `mfa_previous_encryption_key`. Relay oturum istiyorsa parolayı `smtp_password`'e yazın (`printf '%s' '…' > …` değil, bir düzenleyiciyle; kabuk geçmişine düşmesin) ve `SMTP_USER`'ı ayarlayın. Boş `smtp_password` "oturum yok" demektir. Diğer boş secret dosyaları hatadır.

**`mfa_encryption_key` ve `backup_encryption_key`'in bir kopyasını sunucunun dışında**, erişimi kısıtlı bir yerde (şirket parola kasası) saklayın. MFA anahtarı olmadan kayıtlı doğrulayıcı uygulamaları, yedek anahtarı olmadan yedekler açılamaz.

Sertifika: tam zincir `/etc/tayyar/tls/fullchain.pem`, anahtar `/etc/tayyar/tls/privkey.pem`, ikisi de `0644` (dizin `0700`). Relay'in sertifikası şirket CA'sıyla imzalıysa CA dosyasını `EXTRA_CA_CERTS_FILE` ile verin ve `NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca_certs` yazın; sertifika her zaman doğrulanır, doğrulama kapatılamaz.

## 6. İlk başlatma

```bash
dc up -d --wait
```

Sıra: PostgreSQL (ilk açılışta rolleri ve veritabanını kurar), `migrate` (`tayyar_migrator` ile `prisma migrate deploy`, sonra çıkar), API (DDL yetkisi olmadan), `git-ssh`, CI çalıştırıcısı (`runner`, §11), web, Nginx. `dc ps` hepsini `healthy` göstermeli; `migrate` `Exited (0)`.

İlk ADMIN (etkinleştirme bağlantısı bu terminale bir kez yazılır):

```bash
dc run --rm admin-create --username yonetici --email yonetici@sirket.com.tr --name "Ad Soyad"
```

Bağlantıyı açıp parolayı belirleyin. İki adımlı doğrulama şimdilik kapalıdır ([ADR-061](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-061)); ortam dosyasında `MFA_ENABLED=true` ise ilk girişte MFA kurulur. Komut, ACTIVE bir ADMIN varken reddeder.

## 7. Kurulum sonrası

1. **Audit çapa dosyası.** API audit zincirinin çapalarını `/var/lib/tayyar/audit/anchors.jsonl`'a ekler. İlk çapadan sonra (`dc logs api | grep -i anchor` veya dosyanın oluştuğunu görün) yalnızca eklemeye açın: `chattr +a /var/lib/tayyar/audit/anchors.jsonl`. Böylece konteyner ele geçirilse de geçmiş çapalar silinemez ve üzerine yazılamaz (prova sunucusunda denendi: API eklemeye devam eder; üzerine yazma ve silme, API kabının içinden de, `Operation not permitted`). Dosyayı ayrıca sunucu dışına kopyalayın.
2. **Gece yedeği.** `infrastructure/systemd/tayyar-backup.{service,timer}`'ı `/etc/systemd/system/`'e kopyalayın, `WorkingDirectory` ve ortam dosyası yolunu kontrol edin, `systemctl daemon-reload && systemctl enable --now tayyar-backup.timer`. Yedek dizinini sunucu dışına kopyalamak sunucu yedeğinin işidir (3-2-1).
3. **SSH host anahtarları.** Yedekte yoktur (ADR-056 §14). Bir kez sunucu dışına alın; felaket sonrası geri konursa kullanıcılar host anahtarı uyarısı almaz:

   ```bash
   docker run --rm --user 0 --network none -v tayyar_git_ssh_host_keys:/k:ro -v /root:/o \
     --entrypoint tar tayyar/git-ssh:"$TAYYAR_VERSION" -C /k -cpf /o/tayyar-ssh-host-keys.tar .
   ```

   Dosyayı MFA ve yedek anahtarının yanına koyun, sunucudan silin. Kullanıcılara parmak izini duyurun: `ssh-keyscan -p 2222 git.sirket.local | ssh-keygen -lf -`.
4. **Duman testi.** Tarayıcıdan giriş (MFA açıksa kodla); bir proje ve repo oluşturup HTTPS ve SSH ile `clone`/`push`; **Yönetim → Genel bakış**'ta e-posta "açık", alarm yok, yedek yaşı uygun; **E-posta → Test e-postası** gelmeli.

## 8. Güncelleme ve geri dönüş

Migration'lar yalnızca ileri gider. Geri dönüşün güvenli yolu, güncellemeden hemen önce alınan yedektir.

```bash
dc run --rm -T backup                         # 1) yedek; çıktıdaki adı not edin
cd /opt/tayyar && git fetch --tags && git checkout v1.0.1
sed -i 's/^TAYYAR_VERSION=.*/TAYYAR_VERSION=1.0.1/' /etc/tayyar/tayyar.env
dc build && dc up -d --wait                   # 2) migrate yeni migration'ları uygular
dc exec nginx nginx -t && dc exec nginx nginx -s reload   # 3) Nginx ayarını yeniden yükle
```

3. adım atlanmamalı: Nginx ayar dosyaları konteynere dosya olarak bağlıdır ve Compose, dosyanın içeriği değişince konteyneri yeniden oluşturmaz; yeniden yüklenmeyen Nginx eski ayarla çalışmaya devam eder (kesinti olmaz). 2026-12-23'te geliştirme ortamında görüldü: erişim günlüğünde "Bilgisayarını bağla" kodunu kesen ayar ([ADR-080](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-080)) yeniden yüklemeden önce etkili değildi.

Sürüm notunda migration yoksa geri dönüş: eski etiketi checkout, `TAYYAR_VERSION`'ı geri al, `dc up -d --wait` (eski imajlar hâlâ yerelde).

Migration varsa geri dönüş: eski sürüme dön, sonra 1. adımdaki yedeği boş bir kuruluma geri yükle ([DISASTER_RECOVERY.md](DISASTER_RECOVERY.md) §3, aynı adımlar). Güncellemeden sonra yapılan yazmalar kaybolur; bu yüzden güncellemeyi duyurulu bir bakım penceresinde yapın.

## 9. Secret rotasyonu

Genel kural: Compose, bir secret dosyasının **içeriği değişince konteyneri yeniden oluşturmaz**; çalışan konteyner eski değeri tutar. Her değişiklikten sonra o secret'ı kullanan servisleri `--force-recreate` ile yeniden oluşturun. Dosyayı yerinde yazın (aynı yol); izinler `0644` kalsın.

| Secret | Kullanan | Adımlar | Staging'de |
|---|---|---|---|
| TLS sertifikası (yenileme) | nginx | Yeni `fullchain.pem`/`privkey.pem`'i yazın; `dc up -d --force-recreate nginx`. Kontrol: `openssl s_client -connect git.sirket.local:443 </dev/null 2>/dev/null \| openssl x509 -noout -enddate` | Denendi: dosya değişince eski sertifika sunulmaya devam etti, `--force-recreate`'ten sonra yenisi |
| `smtp_password` | api | Dosyayı güncelleyin; `dc up -d --force-recreate api`; Test e-postası | Denenmedi (staging relay'i oturumsuz) |
| `git_ssh_internal_token` | api, git-ssh | `openssl rand -base64 48 \| tr -d '\n=' \| tr '+/' '-_' > …/git_ssh_internal_token`; `dc up -d --force-recreate api git-ssh`; SSH ile bir `clone` | Denendi: yalnızca `git-ssh` yeniden oluşturulunca SSH `clone` reddedildi, ikisi birden oluşturulunca çalıştı |
| Uygulama DB parolası (`tayyar_app`) | api | Aşağıda (a) | Denendi: ağ üzerinden eski parola reddedildi, API yeni parolayla `healthy`; PostgreSQL günlüğünde parola yok |
| Migration DB parolası (`tayyar_migrator`) | migrate, backup, restore, reconcile | Aşağıda (a), `tayyar_migrator` / `migration_database_url` ile; yeniden oluşturulacak sürekli servis yok, sonraki `dc run` yeni değeri okur. Bir `dc run --rm reconcile` ile deneyin | (a) ile aynı yol; ayrıca denenmedi |
| MFA anahtarı | api, mfa-rekey | Aşağıda (b) | Denendi: k1→k2 `mfa-rekey` ile, k2→k3 girişle; eski anahtar olmadan giriş reddedildi |
| Yedek anahtarı | backup, restore | Yeni anahtarı yazın; eski anahtarı **eski yedekler için** kasada tutun (saklama süresi, varsayılan 90 gün, dolana kadar). Eski bir yedeği açmak için geri yüklemede eski anahtar dosyası verilir | Denenmedi |

**(a) PostgreSQL rol parolası.** Parola hiçbir komut satırına ve günlüğe girmesin diye `psql`'in `\password` komutu kullanılır (parolayı istemcide SCRAM ile özetleyip gönderir):

```bash
umask 022
openssl rand -hex 32 > /etc/tayyar/secrets/tayyar_app_password.new
dc exec postgres psql -U tayyar -d tayyar -c '\password tayyar_app'    # iki kez yapıştırın: .new dosyasının içeriği
mv /etc/tayyar/secrets/tayyar_app_password.new /etc/tayyar/secrets/tayyar_app_password
# database_url dosyasında parolayı aynı değerle değiştirin (bir düzenleyiciyle)
dc up -d --force-recreate api
```

`dc ps` API'yi `healthy` göstermeli. Eski parolayla ağ üzerinden bağlantı artık reddedilir. (Konteynerin içinden `127.0.0.1`'e yapılan bağlantılar resmî PostgreSQL imajında parolasız `trust`'tır; deneme oradan yapılırsa yanlış sonuç verir.) Rol parolası dosyası (`tayyar_app_password`) yalnızca ilk kurulumda (boş veritabanı) okunur; güncel tutulması yeniden kurulum içindir.

**(b) MFA şifreleme anahtarı** (ADR-056 §12). Anahtar değişirken eski anahtar bir süre okunur; kullanıcılar bir şey fark etmez:

1. Eski anahtarı `mfa_previous_encryption_key` dosyasına kopyalayın. Ortam dosyasında `MFA_PREVIOUS_ENCRYPTION_KEY_ID` = eski kimlik (ör. `k1`), `MFA_ENCRYPTION_KEY_ID` = yeni kimlik (ör. `k2`).
2. Yeni anahtar: `openssl rand -base64 32 > /etc/tayyar/secrets/mfa_encryption_key`. Yeni anahtarı kasaya koyun (eskisini henüz silmeyin).
3. `dc up -d --force-recreate api`. Giriş yapan kullanıcıların secret'ı yeni anahtara geçer.
4. `dc run --rm mfa-rekey`: kalanların hepsini taşır, audit'e `system.mfa.rekeyed` yazar. Çıktı `no secret left under another key` ise:
5. `mfa_previous_encryption_key` dosyasını boşaltın (`: > …`), `MFA_PREVIOUS_ENCRYPTION_KEY_ID=` boş, `dc up -d --force-recreate api`. Eski anahtarı kasadan, yedek saklama süresi dolunca silin (o tarihe kadarki yedeklerdeki MFA secret'ları eski anahtarla şifrelidir).

Bilinmeyen bir anahtar kimliğiyle şifreli secret okunamaz ve o kullanıcının MFA adımı `500` ile reddedilir (fail closed; API günlüğünde `MFA secret encrypted with unknown key id …`, anahtarın kendisi yazılmaz). `mfa-rekey` bunları sayar ve `1` ile çıkar. Çoğunlukla yanlış anahtar dosyasıdır: doğru anahtarı geri koymak düzeltir. Anahtar gerçekten kayıpsa o kullanıcıların MFA'sı yönetim panelinden sıfırlanır.

## 10. Sorun giderme

- **`migrate` Exited (1):** `dc logs migrate`. API başlamaz (bağımlılık). Migration'ı düzeltip `dc up -d --wait`.
- **API `unhealthy`, günlükte `config:`:** yapılandırma hatası; mesaj hangi değişkenin yanlış olduğunu söyler, değeri yazmaz.
- **`SMTP_PASSWORD: … is empty` değil ama e-posta gitmiyor:** **Yönetim → E-posta**'daki son hata. `ESOCKET`/sertifika hatası çoğunlukla eksik `EXTRA_CA_CERTS_FILE`'dır.
- **Secret değiştirdim, etkisi yok:** `--force-recreate` (yukarıdaki genel kural).

## 11. CI çalıştırıcısı (Faz 12, ADR-060)

`runner` servisi her işi kullan-at bir konteynerde çalıştırır. Docker soketi yalnızca ona bağlanır; API'ye ve diğer servislere verilmez.

- **Soket grubu:** runner root değildir (UID 10001); soketi okuyabilmesi için soketin grubu verilir: env dosyasında `DOCKER_SOCKET_GID=$(stat -c %g /var/run/docker.sock)`.
- **Ayarlar (env dosyası):** `CI_RUNNER_MAX_JOBS` (eşzamanlı iş, varsayılan 2), `CI_RUNNER_NAME`, `CI_HTTP_PROXY` ve `CI_NO_PROXY` (işlerin internete kurumsal vekil üzerinden çıkması gerekiyorsa), `CI_JOB_RUNTIME` (aşağıda), `CI_JOB_DISK_MB` (bir işin kabına yazabileceği en çok veri, varsayılan 10 240 = 10 GB; kullanım 15 saniyede bir ölçülür ve aşan iş durdurulur; çok hızlı yazan bir iş bu arada sınırı biraz geçebilir. Gerekçe: kaplar veritabanı ve repolarla aynı diski kullanır). Diğer iş sınırları kodda sabittir: 4 GB bellek, 2 CPU, 1 024 süreç, işin süresi (en çok 60 dk). İşin logu 4 MB'ta kesilir; fazlası runner'da da tutulmaz. Docker'ın veri dizinini (`/var/lib/docker`) ayrı bir bölüme almak yine de önerilir: sınır, aynı anda çalışan iş sayısı kadar katlanır.
- **İnternet erişimi (açık soru Q9):** işler `npm ci`/`pip install` için paket depolarına, Docker imaj kayıt defterine ulaşmalıdır. Sunucunun internet erişimi yoksa bir vekil (`CI_HTTP_PROXY`) veya yerel ayna gerekir; imajlar önceden `docker pull` ile indirilebilir (runner, yerelde olan imajı yeniden çekmez).
- **İmajlar:** yalnızca **Yönetim → CI** sayfasındaki izin listesindeki imajlar çalışır (varsayılan `node:20/22/24`, `python:3.12/3.13` ve `-slim`/`-alpine` biçimleri).
- **Doğrulama:** **Yönetim → CI** runner'ı "çevrimiçi" göstermeli. Bir deneme reposunda `.tayyar/ci.yml` ile şu adım başarısız olmalı (iç ağa ulaşılamaz): `wget -T 5 -q -O- http://api-internal:3101 || echo engelli`; `wget -T 5 -q -O- http://10.0.0.1 || echo engelli` (şirket ağından bir adres). Çıktıda `engelli` görünmeli.
- **Kalan risk ve ayrı sanal makine:** Docker soketi sunucuda root yetkisine eşdeğerdir; bir konteynerden kaçış sunucuyu ele geçirir. Yük veya risk arttığında runner ayrı bir sanal makineye taşınır: aynı imaj ve `ci_runner_token`; API'nin iç dinleyicisi o makineye özel bir ağ üzerinden ve yalnızca onun adresine açılır (bu açma ayrı bir ADR ile yapılır). Ek yalıtım için host'a gVisor kurulup `CI_JOB_RUNTIME=runsc` verilebilir (işler biraz yavaşlar).
- **Alarm:** 15 dakikadan uzun süredir sırada iş varken hiçbir runner çevrimiçi değilse ADMIN'lere "CI çalıştırıcısı yok" uyarısı gider (Yönetim → Genel bakış → Alarmlar); runner yeniden bağlanınca kapanır.
- **Durdurma:** `dc stop runner` çalışan işleri "Çalıştırıcı durduruldu" hatasıyla bitirir; sıradaki işler bekler. Bir gün içinde alınmayan iş hatayla biter.


## 12. Pages (Faz 15, ADR-066)

Repodaki statik siteler kendi adreslerinde yayınlanır: `https://<etiket>.<PAGES_DOMAIN>`, PR önizlemeleri `https://<etiket>--pr-<numara>.<PAGES_DOMAIN>`. Sitelerin JavaScript'i uygulamanın oturumuna ulaşamasın diye her site **ayrı bir ana bilgisayar adında** çalışır; bu yüzden aşağıdaki DNS ve sertifika adımları zorunludur. `PAGES_DOMAIN` boşsa özellik kapalıdır (ayarlarda "Bu sunucuda Pages yapılandırılmamış" görünür).

- **Alan adı seçimi:** Mümkünse uygulamadan **ayrı bir kayıtlı alan adı** seçin (ör. `sirket-pages.local`); uygulamanın alt alan adı (ör. `pages.git.sirket.local`) da çalışır, ama o zaman site JS'i ana alana zararsız çerezler bırakabilir. Uygulamanın adresi `PAGES_DOMAIN`'in altında olamaz (API başlamaz).
- **DNS:** `*.<PAGES_DOMAIN>` için sunucunun adresine giden joker kayıt (şirket DNS'i).
- **Sertifika:** `*.<PAGES_DOMAIN>` için joker sertifika; env dosyasında `PAGES_TLS_CERT_FILE` ve `PAGES_TLS_KEY_FILE` (izinler ana sertifikadaki gibi). Verilmezse ana sertifika kullanılır; o zaman SAN'ında joker ad bulunmalıdır.
- **Env dosyası:** `PAGES_DOMAIN=sirket-pages.local`. İsteğe bağlı: `PAGES_PORT` (HTTPS 443 dışında yayınlanıyorsa, ör. staging'de `8443`), `PAGES_MAX_SITE_BYTES` (varsayılan 200 MB), `PAGES_MAX_FILES` (varsayılan 20 000). Nginx site bloğunu başlarken `PAGES_DOMAIN`'den üretir (`infrastructure/nginx/templates/pages.prod.conf.template`); değişiklikten sonra `dc up -d --wait`.
- **Disk:** Yayınlar `git_storage` biriminde `pages/` altında durur (site başına son 5 yayın + açık PR önizlemeleri; her biri en çok 200 MB). **Yedeğe girmez** (kaynaktan yeniden üretilir; [DISASTER_RECOVERY](DISASTER_RECOVERY.md) §5).
- **Doğrulama:**
  1. Bir deneme reposunda Ayarlar → Pages'i açın (kaynak: dal, klasör `/`); birkaç saniye içinde "Yayında" görünmeli.
  2. Adres yeni bir sekmede açılınca uygulamaya gidip geri dönmeli ve sayfa görünmeli (giriş el sıkışması).
  3. Site adresinde `curl -sI https://<etiket>.<PAGES_DOMAIN>/api/v1/user` → `302` (uygulamanın API'si site adında yok); uygulama adresinde `curl -sI https://<uygulama>/_pages/x/` → `404`.
  4. Tarayıcı geliştirici araçlarında site sekmesinde `__Host-tayyar_session` çerezi **görünmemeli**; yalnızca `__Host-tayyar_pages` olmalı.
- **Kötüye kullanım:** Bir site uygunsuz içerik yayınlıyorsa sistem ADMIN'i repo üyesi olmadan gerekçeyle durdurur: `PUT /api/v1/admin/repos/<ns>/<repo>/pages {"enabled": false, "reason": "…"}` (audit: `admin.pages_suspended`); site girişleri hemen biter.
- **Geliştirme yığını:** `http://<etiket>.pages.localhost:8080` (tarayıcılar `*.localhost`'u bu makineye çözer); `STACK_PAGES_DOMAIN=` boş verilirse kapalıdır.
