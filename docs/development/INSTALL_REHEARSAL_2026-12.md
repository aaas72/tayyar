# Temiz sunucuda kurulum provası (2026-12-16)

Canlıya geçiş öncesi sıradaki iş ([PROJECT_STATUS](../PROJECT_STATUS.md), "Canlı öncesi çalışmalar"). Amaç: [INSTALL.md](../operations/INSTALL.md) ve [DISASTER_RECOVERY.md](../operations/DISASTER_RECOVERY.md) boş bir Linux sunucusunda harfiyen uygulanınca çalışıyor mu? Staging (macOS, Docker Desktop) sunucuya özgü adımları (güvenlik duvarı, systemd, `chattr`) deneyemiyordu.

## Ortam

- **Sunucu:** Ubuntu 24.04, systemd, Docker Engine 29.10 ve Compose (Docker'ın kendi apt deposundan). Docker Desktop'ın Linux sanal makinesinde ayrıcalıklı bir kap; 10 çekirdek, 7,7 GB bellek, arm64. Kendi `iptables`'ı, ağ ad alanı ve ext4 diski var.
- **Repo:** sunucuya `git clone` ile alındı, `c71f1a9` ve öncesi.
- **Şirket benzerleri:**
  - CA: bir deneme CA'sı. Sunucu sertifikası `127.0.0.1`, `git.prova.test` ve `*.pages-prova.test` adlarını taşıyordu.
  - SMTP relay: sunucunun dışında, ayrı bir adreste Mailpit (STARTTLS zorunlu, sertifikası deneme CA'sından; `EXTRA_CA_CERTS_FILE` ile doğrulandı).
  - Kullanıcı ağı: Mac'in adresi izinli tek ağ oldu. Aynı ağda başka bir adres "şirket dışı" yerine kullanıldı.
- **Sürüm:** repoda sürüm etiketi yoktu (bulgu 3), `TAYYAR_VERSION=1.0.0-rc1`, güncellemede `1.0.0-rc2`.

## Adımlar ve sonuçlar

| Adım | Sonuç |
|---|---|
| §2 dizinler, ortam dosyası | Belgedeki izinlerle (`0700`, `10001:10001`). `git checkout v0.10.0` başarısız: etiket yok |
| §4 imajlar | Derlendi. İkinci sunucuda boş Docker'la 122 sn |
| §5 secret'lar | 11 dosya. İkinci çalıştırma hiçbirine dokunmadı |
| §6 ilk başlatma | 31 sn'de hepsi sağlıklı, `migrate` `Exited (0)`. Dinlenen portlar yalnızca 443, 80, 2222 |
| §6 ilk ADMIN | Bağlantı terminalde. Komut, MFA kapalıyken "ilk girişte MFA kurulur" yazıyordu (bulgu 5) |
| Duman testi (HTTPS, CI, Pages, e-posta, SSH) | **52/52**, CSP ihlali 0 |
| §3 güvenlik duvarı | Önce her şey açıktı. Kurallardan sonra hepsi istenen gibi (aşağıdaki tablo) |
| §7.1 çapa + `chattr +a` | API ekliyor. Üzerine yazma ve silme, API kabının içinden de, `Operation not permitted` |
| §7.2 systemd yedeği | `systemctl start` ile 5 sn'de şifreli yedek. Zamanlayıcı her gece 02:30'da |
| §7.3 SSH host anahtarları | Belgedeki komutla dışa alındı, felaket sonrası aynı parmak izi |
| DR §3, ikinci boş sunucu | Sayılar ve tüm ref'ler aynı, zincir sağlam, uzlaştırma temiz, duman testi 52/52. Boş sunucudan çalışır duruma yaklaşık 3 dk. Ayrıntı: [DISASTER_RECOVERY §4b](../operations/DISASTER_RECOVERY.md) |
| Geri yüklemeden sonra audit mühürlemesi | **Durdu** (bulgu 1) |
| §8 güncelleme (yedek → yeni sürüm → derle → başlat) | Derleme 77 sn, eski sürüm bu sırada çalışıyordu. Kesinti 36 sn. Yeni migration uygulandı, mühürleme yeniden başladı (119 kayıt, çapa eklendi, zincir sağlam) |
| Yeniden başlatma | Yığın kendiliğinden kalktı. **Güvenlik duvarı kuralları kayboldu** (bulgu 2) |

Güvenlik duvarının etkisi (yeniden başlatmadan sonra, yeni birimle aynı sonuç):

| Deneme | Kuralsız | Kurallı |
|---|---|---|
| İzinli adres → HTTPS, SSH | açık | açık |
| Başka adres → HTTPS | açık | zaman aşımı |
| API (`tayyar-smtp`) → relay:587 | açık | açık |
| API → relay'in başka portu, internet | açık | kapalı |
| Nginx (`tayyar-edge`) → internet | açık | kapalı |
| CI işi → npm kayıt defteri | açık | açık |
| CI işi → özel ağ (relay), sunucunun kendisi, Docker köprüsü | açık | kapalı |
| CI işi → metadata adresi | kapalı | kapalı |

## Bulgular

| # | Bulgu | Etki | Düzeltme | Kanıt |
|---|---|---|---|---|
| 1 | Geri yüklemeden sonra audit mühürlemesi duruyordu. Mühürleme ufku, eski PostgreSQL kümesinin işlem numarasıydı; yeni küme numaraları baştan sayıyordu | Yeni kayıtlar, yeni sayaç eskisine yetişene kadar mühürlenmez ve çapalanmaz. Üretimde bu aylar sürebilir. Değiştirilen kayıt bu sürede fark edilmez | Gelecekteki bir ufuk atılır, yenisi yazılır (`d16271b`, migration `20261216120000_audit_seal_restored_horizon`) | e2e `audit-chain` "a horizon restored from another cluster": düzeltme olmadan zaman aşımı, düzeltmeyle 12/12. Sahada: güncellemeden sonra ikinci turda 119 kayıt mühürlendi |
| 2 | Güvenlik duvarı kuralları yeniden başlatmada kayboluyordu. Belge yalnızca "dağıtımın aracını kullanın" diyordu | Sunucu her yeniden başlatmada fark edilmeden tüm ağlara açılırdı | `infrastructure/firewall/tayyar-firewall.sh` ve `tayyar-firewall.service` (`c4044c5`). Kurallar Docker başlamadan önce kurulur. Ayarlar doğrulanır ve kabukta çalıştırılmaz. Ayar bozuksa Docker başlamaz (kapalı kalır, açık kalmaz). INSTALL §3 yeniden yazıldı | Prova: yeniden başlatma (kurallar Docker'dan 20 ms önce), `systemctl restart docker` (kurallar kaldı), içinde kabuk komutu olan `ALLOW` (reddedildi, Docker başlamadı), sonra yukarıdaki tablo |
| 3 | Repoda sürüm etiketi yok. Belge `v0.10.0` diyordu | Kılavuz ilk adımda takılır. Hangi kodun çalıştığı belirsiz kalır | Belgeler ve örnek ortam dosyası `v1.0.0` / `1.0.0`. **Etiket canlıya çıkışta oluşturulacak** (ürün sahibi onayıyla) | – |
| 4 | Örnek ortam dosyasında Pages, CI disk sınırı, runner adı ve kaynak sınırı ayarları yoktu | Pages kurulumda unutulur, açılmaz | Eklendi (`6bc7f29`) | Compose değişkenleri ile örnek dosya karşılaştırıldı |
| 5 | `admin-create`, MFA kapalıyken "ilk girişte MFA kurulur" yazıyordu | Yanıltıcı | Mesaj ayara bağlı (`3b23670`) | unit `admin-create.spec` |
| 6 | DR'de çapa dosyası geri konunca `chattr +a` yeniden yapılmıyordu | Felaketten sonra çapa dosyası korumasız | DISASTER_RECOVERY §3 adım 9 | – |
| 7 | Üç test yük altında ya da başka dosyalarla aynı anda düşüyordu: `common-passwords` (70 bin ayrı `expect`), `pages-settings` (1 sn bekleme), `email` (başka dosyaların "yeni kimlik bilgisi" e-postaları kuyrukta önüne geçiyordu) | Kapı ve e2e yanlış alarm verir | Tek `expect` (9 sn → 0,7 sn), bekleme 5 sn (`c71f1a9`); `email` yalnızca kendi kullanıcılarının satırlarını gönderiyor (`07d50e4`) | Web paketi 3 kez üst üste 473/473; tam e2e 754/754 |

Ürün hatası olmayan bir not: iç içe Docker'da containerd anlık görüntü sürücüsü overlay üstünde çalışmadı; prova için `overlay2`'ye geçildi. Gerçek sunucuda bu durum olmaz.

## Test durumu

Kapı: shared 420, api unit 696, web 473, runner 41 + 6. Tam e2e 754/754 (2 atlandı), lint, typecheck, shellcheck temiz.

## Doğrulanamayanlar

- **Gerçek şirket ağı:** VPN aralıkları, DNS, kurumsal sertifika, oturumlu relay (`smtp_password`). Bunlar INSTALL'da **"şirket ağında doğrulanacak"** olarak işaretli.
- **x86_64:** prova arm64'te yapıldı. Sabitlenen temel imajlar (`node:24-alpine`, `postgres:18-alpine`, `nginx-unprivileged`) çok mimarili indeks digest'leri; ikisini de içeriyor.
- **Gerçek sunucu kaynakları ve gerçek boyutta veri:** yük testinde ölçülecek.
- **IPv6:** betik yalnızca IPv4'ü kapsıyor (INSTALL §3).
