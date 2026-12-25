# Tayyar

[![CI](https://github.com/ensarsnr/tayyar/actions/workflows/ci.yml/badge.svg)](https://github.com/ensarsnr/tayyar/actions/workflows/ci.yml) [![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue)](LICENSE)

Kendi sunucunuza kurduğunuz, bağlanması kolay bir Git platformu: bilgisayarınızı tek komutla git'e bağlarsınız, bir sunucuyu tek komutla bir dalı yayınlar hâle getirirsiniz. Repolar, pull request'ler, kod incelemesi, dahili CI ve statik siteler, kendi sunucunuzda.

[English](README.md) · [Geliştirme kılavuzu](docs/development/DEVELOPMENT.md) · [Kurulum](docs/operations/INSTALL.md) · [Mimari](docs/architecture/SYSTEM_ARCHITECTURE.md)

![Repo sayfası](docs/screenshots/tr/repository.png)

> **Durum: 1.0 öncesi.** Aşağıdaki özellikler yazıldı ve test edildi; kurulum boş bir sunucuda prova edildi. Ancak proje henüz canlıda çalışmadı. Arayüz İngilizce ve Türkçedir: herkes kendi dilini seçer, e-postalar ve sunucu mesajları da o dilde gelir. Yeni bir kurulum İngilizce açılır; Türkçe konuşan bir ekip için `TAYYAR_DEFAULT_LOCALE=tr` ayarlayın. Tasarım belgeleri İngilizcedir.

## Neden bir Git platformu daha

Tayyar'ı iki ilke şekillendirdi:

- **Zor olan kısım Git olmamalı.** "Bilgisayarını bağla" tek satırlık bir komut verir: git kimliğini ayarlar ve erişim anahtarını kaydeder; kimse token kopyalamaz, git ayarı düzenlemez. "Sunucu bağla" aynısını yayın için yapar: komutu bir VPS'e yapıştırırsınız, sunucu seçtiğiniz dalı izler.
- **Kod şirkette kalır.** Tek sunucu, tek veritabanı; dış servis ve telemetri yok. Güvenlik açığı verisi yerelde eşleştirilir; paket listeleri sunucudan çıkmaz.

Bugün fork, webhook, paket deposu ya da SSO gerekiyorsa Gitea, Forgejo ya da GitLab kullanın. Bkz. [eksikler](#eksikler).

## Özellikler

| Alan | Neler var |
| --- | --- |
| Repolar | Kişisel ve proje repoları, roller (raportör, geliştirici, bakımcı, sahip), şablonlar, arşiv, devir, 30 gün geri alınabilen çöp kutusu |
| Git | HTTPS (erişim token'ı) ve SSH, dal koruması, push boyut sınırı, push'ta gizli bilgi taraması |
| Kod | Dosya gezgini, geçmiş, blame, karşılaştırma, repolar arası kod araması, dosyaya git, tarayıcıdan düzenleme ve yükleme |
| Pull request | Satır yorumlu inceleme, tek tıkla uygulanan öneriler, zorunlu onay ve kontroller, CODEOWNERS, squash ve merge commit |
| Issue | Etiketler, atananlar, bahsetme, `closes #N`, uygulama içi ve e-posta bildirimleri |
| CI | `.tayyar/ci.yml`, kaplarda çalışan işler, secret'lar, zorunlu durum kontrolleri, secret'ları maskelenmiş loglar |
| Pages | Bir daldan ya da CI derlemesinden statik site, PR başına önizleme, şirket geneli ya da repoya özel erişim |
| Yayın | Sunucu, tek repoya özel salt okunur anahtarla dalı kendisi çeker ve her yayını bildirir; ya da CI ile gönderme |
| Sürümler | Etiketler, otomatik notlu sürümler, kaynak arşivleri |
| Güvenlik | OSV verisiyle çevrimdışı eşleştirilen bağımlılık uyarıları, mühürlü özet zincirli denetim kaydı, isteğe bağlı TOTP MFA, HttpOnly çerezde oturum, nonce tabanlı CSP |
| İşletim | Şifreli yedek ve geri yükleme, gecelik repo bakımı ve haftalık bütünlük kontrolü, yerleşik alarmlar, yönetim paneli |

| Pull request | İnceleme |
| --- | --- |
| ![Pull request](docs/screenshots/tr/pull-request.png) | ![Değişen dosyalar](docs/screenshots/tr/review.png) |

Uygulama içi kılavuz, yeni kullanıcıyı ilk girişten ilk push'a kadar götürür:

![Yardım](docs/screenshots/tr/help.png)

## Nasıl kuruldu

pnpm monorepo içinde modüler bir monolit. Mikroservis yok.

| Yol | Ne |
| --- | --- |
| `apps/web` | Next.js 16 (App Router, Tailwind) |
| `apps/api` | NestJS 12, Prisma 7, PostgreSQL 18; yerel `git` komutunu doğrudan çalıştırır, hiçbir zaman kabuk üzerinden değil |
| `apps/runner` | CI çalıştırıcısı: iş başına bir kap, özel ağlara erişim yok |
| `apps/git-ssh` | SSH girişi (zorunlu komutlu OpenSSH) |
| `packages/shared` | Web ve API'nin ortak zod şemaları ve tipleri |
| `infrastructure/` | Dockerfile'lar, Nginx ayarı, güvenlik duvarı ve systemd birimleri |
| `docs/` | Bağlayıcı teknik belge: mimari, güvenlik ve 86 mimari karar kaydı |

Kodun uyduğu kurallardan bazıları (her biri lint ya da testle denetlenir):

- `git` ve diğer bütün süreçler argüman dizisiyle, izinli alt komut listesiyle ve temiz bir ortamla çalışır; `exec`, `shell: true` ve güvensiz ham SQL yasaktır.
- API, PostgreSQL'e hiçbir zaman süper kullanıcı olarak bağlanmaz; migration'lar ayrı bir rolle çalışır.
- Secret ve token'lar özetlenmiş ya da şifrelenmiş saklanır; loglara ve denetim kaydına yazılmaz.
- Dış telemetri paketi yoktur.

## Deneyin

Gerekenler: Node.js ≥ 24, pnpm 12, Docker (Compose v2), Git ≥ 2.45.

```bash
git clone https://github.com/ensarsnr/tayyar.git && cd tayyar
cp .env.example .env          # bütün change-me-* değerlerini değiştirin (ör. openssl rand -hex 24)
pnpm install
pnpm db:up && pnpm db:migrate
pnpm stack:up                 # nginx + web + api + git-ssh + postgres
pnpm admin:create --username admin --email admin@example.com --name "Admin"
```

Son komutun yazdırdığı aktivasyon bağlantısını açın, parolanızı belirleyin ve http://127.0.0.1:8080 adresinden giriş yapın. `pnpm db:seed:demo` demo kullanıcılar, projeler ve repolar ekler (`DEMO_LOCALE=en` ile İngilizce içerik). Ayrıntılar [geliştirme kılavuzunda](docs/development/DEVELOPMENT.md); gerçek sunucu için [kurulum kılavuzunu](docs/operations/INSTALL.md) izleyin (TLS, dosyadan secret'lar, güvenlik duvarı, yedekler). Her [sürüm](https://github.com/ensarsnr/tayyar/releases) imajları amd64 ve arm64 için GitHub Container Registry'ye yükler; sunucunun imajları derlemesi gerekmez.

## Testler

| Takım | Sayı | Neye karşı çalışır |
| --- | --- | --- |
| API uçtan uca | 786 | Gerçek PostgreSQL, gerçek `git`; bağlama betikleri için gerçek `sh` ve `curl` |
| API birim | 750 | |
| Web | 563 | jsdom altında bileşenler |
| Shared | 429 | |
| Runner, git-ssh, betikler | 75 | |
| Tarayıcı duman testi | 57 adım | Üretim ayarlı yığına karşı HTTPS üzerinden headless Chrome; SSH, Pages ve CI dahil |

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e
```

Ayrıca kayıtlı: bir [güvenlik incelemesi](docs/development/SECURITY_REVIEW_2026-12.md), boş sunucuda [kurulum ve felaket kurtarma provası](docs/development/INSTALL_REHEARSAL_2026-12.md) ve 50 eşzamanlı kullanıcıyla [yük testi](docs/development/LOAD_TEST_2026-12.md).

## Eksikler

Yok: fork, webhook, milestone, proje panosu, wiki, discussions, gist, Git LFS, paket deposu, SSO (LDAP, OIDC), katkıda bulunanlar ve diller dışında istatistikler, emoji tepkileri. Yayının geçmişi ve "geri dön" düğmesi yok. Bağlama betikleri macOS ve Linux'ta test edildi; Windows'ta Git Bash gerekir ve denenmedi.

## Katkı ve güvenlik

Bkz. [CONTRIBUTING.md](CONTRIBUTING.md). Güvenlik açıklarını lütfen herkese açık bir issue ile değil, [SECURITY.md](SECURITY.md) dosyasında anlatıldığı gibi özel olarak bildirin.

## Lisans

Telif hakkı © 2026 Ensar Şener.

Tayyar, [GNU Affero Genel Kamu Lisansı sürüm 3](LICENSE) altında özgür yazılımdır. Değiştirilmiş bir sürümünü ağ üzerinden hizmet olarak sunarsanız, o hizmetin kullanıcılarına kaynak kodunu sunmanız gerekir. Üçüncü taraf malzeme [NOTICE.md](NOTICE.md) dosyasında listelenir.
