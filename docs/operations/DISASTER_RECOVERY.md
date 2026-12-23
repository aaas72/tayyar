# Felaket Kurtarma (DR)

Sunucu, disk veya veritabanı kaybında Tayyar'ın yedekten yeni bir kuruluma nasıl geri getirileceği. Yedeğin kendisi: [RUNBOOK.md](RUNBOOK.md) §1–2. Kurulum: [INSTALL.md](INSTALL.md). Karar: [ADR-056](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-056) §11, §14.

RPO/RTO hedefi ürün sahibi tarafından henüz belirlenmedi (ADR-050 §1). Bugünkü durum: **RPO** son başarılı yedeğin yaşıdır (gece yedeğiyle en çok yaklaşık 24 saat; 26 saati geçerse "Yedek" alarmı gelir). **RTO** aşağıdaki tatbikatta ölçüldü.

## 1. Sunucu dışında ne olmalı

Yedek tek başına yetmez. Felaket gününden önce şunlar sunucunun dışında, erişimi kısıtlı bir yerde (şirket parola kasası, ayrı yedek sunucusu) bulunmalı:

| Ne | Neden | Ne zaman güncellenir |
|---|---|---|
| Yedek dizini (`/var/backups/tayyar`) | Veritabanı ve tüm repolar (şifreli) | Her gece (sunucu yedeği kopyalar) |
| `backup_encryption_key` | Yedekler onsuz açılamaz | Yedek anahtarı rotasyonunda (eskisi saklama süresi boyunca kalır) |
| `mfa_encryption_key` (ve kimliği, ör. `k1`) | Kayıtlı doğrulayıcılar onsuz çalışmaz | MFA anahtarı rotasyonunda |
| SSH host anahtarları (`tayyar-ssh-host-keys.tar`) | Yoksa kullanıcılar "host key changed" uyarısı alır | Bir kez, kurulumda |
| Audit çapa dosyası (`anchors.jsonl`) | Geri yüklenen audit zincirinin değiştirilmediğini kanıtlar | Düzenli (sunucu yedeği) |
| `/etc/tayyar/tayyar.env` ve TLS sertifikası | Aynı ayarlarla kurulum | Değiştikçe |

Diğer secret'lar (PostgreSQL parolaları, iç SSH token'ı) saklanmaz: yeni kurulumda yeniden üretilir.

## 2. Ne zaman

- Sunucu veya disk kaybı, veritabanının bozulması, fidye yazılımı: buradaki adımlar, yeni bir sunucuda.
- Hatalı bir güncellemeden geri dönüş (migration'lı sürüm): aynı adımlar, güncellemeden önceki yedekle ([INSTALL.md](INSTALL.md) §8).
- Tek bir reponun bozulması: tam geri yükleme gerekmez; önce `dc run --rm reconcile` raporuna bakın.

## 3. Adımlar

Yeni sunucuda [INSTALL.md](INSTALL.md) §1–4 (önkoşullar, dizinler, güvenlik duvarı, imajlar) aynen yapılır. Sonra:

1. **Saklanan anahtarları ve ayarları geri koyun.** `/etc/tayyar/tayyar.env`, TLS dosyaları; `/etc/tayyar/secrets/` altına kasadaki `mfa_encryption_key` ve `backup_encryption_key` (`0644`, dizin `0700`). Ortam dosyasındaki `MFA_ENCRYPTION_KEY_ID` saklanan anahtarın kimliği olmalı.
2. **Diğer secret'ları üretin:** INSTALL.md §5'teki `deploy.mjs secrets` komutu. Var olan iki anahtara dokunmaz, eksikleri oluşturur.
3. **Yedeği ve çapa dosyasını yerine koyun:** yedek dizinini `/var/backups/tayyar/`'e, `anchors.jsonl`'u `/var/lib/tayyar/audit/`'e (sahibi `10001:10001`).
4. **Yalnızca PostgreSQL'i başlatın** (boş veritabanı, roller kurulur; migration çalışmaz):

   ```bash
   dc up -d --wait postgres
   ```

5. **SSH host anahtarlarını geri koyun:**

   ```bash
   docker run --rm --user 0 --network none -v tayyar_git_ssh_host_keys:/k -v /root:/o:ro \
     --entrypoint tar tayyar/git-ssh:"$TAYYAR_VERSION" -C /k -xpf /o/tayyar-ssh-host-keys.tar
   ```

6. **Geri yükleyin.** Yedek adı, yedek dizinindeki alt dizindir (en yenisi: `ls /var/backups/tayyar | tail -1`):

   ```bash
   dc run --rm -T restore 2026-12-08T10-31-04-611Z
   ```

   Önce manifest imzası ve her dosyanın özeti doğrulanır; boş olmayan hedef hiçbir şey değiştirilmeden reddedilir. Beklenen son satır: `restore: done; reconcile clean`.

7. **Yığını başlatın:** `dc up -d --wait`. `migrate` "No pending migrations to apply." yazmalı (yedek, aynı sürümün şemasını taşır). Yedek daha eski bir sürümdense `migrate` eksik migration'ları uygular.
8. **Doğrulayın:**
   - Bir ADMIN giriş yapar ve MFA kodu kabul edilir (MFA anahtarı doğru).
   - **Yönetim → Genel bakış**: kullanıcı, proje, repo ve açık PR sayıları felaket öncesiyle aynı (son yedeğe göre).
   - **Yönetim → Audit → Zinciri doğrula**: zincir sağlam, çapa bulgusu yok.
   - Bir repo HTTPS ve SSH ile klonlanır; SSH'ta host anahtarı uyarısı çıkmaz.
   - `dc run --rm reconcile`: `"clean": true`.
9. **Sonra:** gece yedeği zamanlayıcısını kurun ve çapa dosyasını yeniden yalnızca eklemeye açın (`chattr +a /var/lib/tayyar/audit/anchors.jsonl`; INSTALL.md §7). Geri yüklemeden sonra audit mühürlemesi iki tur (en çok 10 dakika) içinde yeniden başlar. İlk gece yedeği gelene kadar "Yedek" alarmı açık kalabilir (son başarılı yedek, geri yüklenen yedektir). Kullanıcılara son yedekten sonraki yazmaların (push, PR, yorum) kaybolduğunu duyurun; yerel klonlarında olan commit'ler yeniden push edilebilir.

## 4. Tatbikat (staging, 2026-12-08)

Yerel staging yığınında (Faz 10, P10-11), yukarıdaki adımlar betikle uygulandı:

1. Yedek alındı; SSH host anahtarları ile MFA ve yedek anahtarı "sunucu dışına" kopyalandı.
2. Felaket: `docker compose down -v` (tüm volume'ler: veritabanı, Git storage, SSH host anahtarları) ve iki anahtar dışındaki tüm secret dosyaları silindi.
3. Yeni kurulum: yeni secret'lar (iki anahtar aynı kaldı), yalnızca PostgreSQL, SSH host anahtarları geri kondu.
4. Geri yükleme, yığının başlatılması, doğrulama.

| Kontrol | Felaket öncesi | Sonrası |
|---|---|---|
| Kullanıcı (aktif/askıda/kapalı), proje, repo (+çöp), açık PR | 4/0/0, 3, 5+0, 1 | 4/0/0, 3, 5+0, 1 |
| `yonetici` girişi + TOTP | çalışıyor | çalışıyor (aynı MFA anahtarı) |
| Audit zinciri | sağlam | sağlam (101 kayıt), çapa bulgusu 0 |
| `git clone` (HTTPS, yeni PAT) `ui-repo` HEAD | `d4160153ae21` | `d4160153ae21`, `git fsck` temiz |
| Uzlaştırma | temiz | `"clean": true` |
| SSH host anahtarı (ED25519) | `SHA256:PZY2fB3r…HPA` | aynı |
| Geri yükleme çıktısı | – | 3 repo bundle'dan, 2 boş repo; fsck hatası 0; reconcile temiz |

Süreler (saniye):

| Adım | Süre |
|---|---|
| Yedek ve dış kopyalar | 6 |
| Yeni kurulum (secret'lar, PostgreSQL, host anahtarları) | 6 |
| Geri yükleme | 1 |
| Yığının başlatılması (migrate, API, web, Nginx sağlıklı) | 18 |
| **Geri yüklemeden çalışır duruma** | **25** |
| Doğrulama (betik; TOTP penceresi beklemesi dahil) | 23 |
| İmajların önbelleksiz derlenmesi (`build --no-cache`; 10 çekirdekli geliştirme makinesi, temel imajlar ve pnpm paket deposu önbelleği yerelde) | 76 |

Staging küçük bir veri kümesidir (5 repo, yaklaşık 140 KB). Gerçek sunucuda geri yükleme süresi veritabanı ve repo boyutuyla büyür; bundle'lar sırayla açılır ve her repo `fsck`'ten geçer. Boş bir sunucuda temel imajların ve npm paketlerinin indirilmesi de derleme süresine eklenir. Gerçek RTO; sunucunun hazırlanması, imajların derlenmesi ve yedeğin kopyalanması dahil, P10-13'te ilk gerçek tatbikatla ölçülmeli. Tatbikat yılda en az bir kez ve her büyük sürümden sonra tekrarlanmalı.

## 4b. Tatbikat (boş sunucu, 2026-12-16)

Canlı öncesi kurulum provasında ([INSTALL_REHEARSAL_2026-12](../development/INSTALL_REHEARSAL_2026-12.md)). Birinci sunucu INSTALL.md'ye göre kuruldu, duman testinden geçti, yedeği alındı. Kasaya yedek dizini, iki anahtar, SSH host anahtarları, çapa dosyası ve ortam dosyası kopyalandı. Sonra birinci sunucu kapatıldı. İkinci, **boş** bir Ubuntu 24.04 sunucusunda (yalnızca Docker kurulu) yukarıdaki adımlar harfiyen uygulandı.

| Kontrol | Felaket öncesi | Sonrası |
|---|---|---|
| Kullanıcı, proje, repo, açık PR, issue, sürüm, CI çalıştırması, Pages sitesi, SSH anahtarı | 2, 1, 7, 2, 1, 1, 5, 2, 1 | aynı |
| Audit kaydı | 114 | 114 + geri yükleme ve uzlaştırmanın kendi kayıtları |
| 7 reponun tüm ref'leri (ref adı + nesne özeti) | parmak izi | aynı |
| SSH host anahtarı (ED25519) | `SHA256:KY0/ANAS…WX8` | aynı |
| Audit zinciri ve çapa | sağlam | sağlam, çapa bulgusu 0 |
| Pages | 2 site: 3 daldan yayın, 1 CI yayını | daldan yayınlar 15 sn içinde kendiliğinden yeniden hazır; CI yayını "Dosyalar yedekte yok…" notuyla düştü (§5'teki gibi) |
| Uzlaştırma | – | `"clean": true` |
| Duman testi (güvenlik duvarı açık) | 52/52 | 52/52 |

| Adım | Süre |
|---|---|
| Dizinler, kasadaki dosyalar, güvenlik duvarı | 1 sn |
| İmajların derlenmesi (boş Docker, temel imajlar ve npm paketleri internetten) | 122 sn |
| Secret'lar, PostgreSQL, SSH host anahtarları | 18 sn |
| Geri yükleme (6 bundle, 1 boş repo, fsck) | 1 sn |
| Yığının başlatılması | 22 sn |
| **Boş sunucudan çalışır duruma (yedeğin kopyalanması hariç)** | **yaklaşık 3 dk** |

**Bulunan hata:** geri yüklemeden sonra audit mühürlemesi durdu. Mühürleme ufku eski PostgreSQL kümesinin işlem numarasını taşıyordu; yeni küme ise numaraları baştan sayıyordu. Yeni sayaç eskisine yetişene kadar hiçbir kayıt mühürlenmiyordu. Üretimde bu aylar sürebilirdi. Düzeltildi (`d16271b`, migration `20261216120000_audit_seal_restored_horizon`): gelecekteki bir ufuk atılır. Aynı sunucuda güncelleme provasında doğrulandı: migration'dan sonraki ikinci turda bekleyen 119 kaydın hepsi mühürlendi ve çapa eklendi.

## 5. Bilinen sınırlar

- Son yedekten sonraki yazmalar kaybolur (RPO). Daha sık yedek, RPO/RTO kararıyla (ürün sahibi) gelir.
- E-posta kuyruğunda bekleyen ve yedekte olan iletiler geri yüklemeden sonra gönderilir; bunlar felaket öncesi olaylara ait olabilir.
- Pages yayınları (`git_storage/pages/`) yedekte yoktur, kaynaktan yeniden üretilir (ADR-066 §6). Geri yüklemeden sonra API, dosyası olmayan yayınları ilk birkaç dakikada fark eder: **dal kaynaklı** siteler kendiliğinden yeniden yayınlanır (aynı sürüm, adres değişmez); **CI kaynaklı** sitelerin yayını "Dosyalar yedekte yok; yeniden yayın için CI'ı yeniden çalıştırın." notuyla düşer ve site, CI yeniden çalışana kadar "yayında değil" görünür. Site girişleri (`pages_sessions`) yedekle döner ama ana oturumlara bağlıdır; oturumlar sonlandırılınca onlar da biter.
- Kod araması dizini (`code_search_files`, `code_search_repos`) yedekte yalnızca tablo olarak vardır, satırları yoktur ([ADR-068](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-068) §11). Geri yüklemeden sonra API'nin tutarlılık işi (ilk 10 dakika içinde) her repoyu kuyruğa alır ve dizin Git'ten baştan kurulur. Bu sürede aramada "dizinleniyor" notu görünür ve sonuçlar eksik olabilir. Yönetici beklemek istemezse sistem sayfasından "Dizini yeniden kur" diyebilir.
- Oturumlar yedekle birlikte geri gelir. Felaket bir güvenlik olayıysa geri yüklemeden sonra tüm oturumları sonlandırın ve parolaları/PAT'leri sıfırlatın ([security/](../security/README.md)).
