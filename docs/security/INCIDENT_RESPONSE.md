# Olay Müdahalesi: Sızan Kimlik Bilgisi, Hesap Ele Geçirme

İki sık olay için adımlar. Önce **durdur**, sonra **incele**, sonra **geri dön**. Mimari: [SECURITY_ARCHITECTURE](../architecture/SECURITY_ARCHITECTURE.md) §5, [ADR-057](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-057). Her yönetici işlemi audit'e yazılır.

## Elinizdeki araçlar

| Kim | Nerede | Ne yapar |
|---|---|---|
| Kullanıcı | **Ayarlar → Güvenlik → Kişisel erişim token'ları** | Tek bir PAT'i iptal eder; son kullanım zamanı görünür (IP yalnızca veritabanında: `personal_access_tokens.last_used_ip`) |
| Kullanıcı | **Ayarlar → SSH anahtarları** | Tek bir anahtarı siler; son kullanım zamanı görünür |
| Kullanıcı | **Ayarlar → Güvenlik → Oturumlar** | Oturumları (IP, tarayıcı, son görülme) görür, tek tek kapatır |
| Kullanıcı | **Ayarlar → Güvenlik → Parola** | Parolayı değiştirir; **diğer oturumlar** kapanır (PAT'ler ve SSH anahtarları kalır) |
| ADMIN | **Yönetim → Kullanıcılar → ⋯ → Askıya al** | Hemen: tüm oturumlar ve PAT'ler iptal, **tüm SSH anahtarları silinir** (parmak izleri audit'e), giriş reddedilir. Yeniden etkinleştirme bunların hiçbirini geri getirmez |
| ADMIN | **⋯ → MFA sıfırla** (gerekçe zorunlu) | MFA faktörü ve kurtarma kodları silinir, oturumlar ve PAT'ler iptal edilir |
| ADMIN | **⋯ → Parola sıfırlama bağlantısı oluştur** | Tek kullanımlık bağlantı (e-posta açıksa kullanıcıya gider) |
| ADMIN, AUDITOR | **Yönetim → Audit** | Eylem öneki, aktör, tarih ve repoya göre filtre; CSV/NDJSON dışa aktarma; zincir doğrulama |

Audit'te Git için kalanlar: her `push` (`git.push`, reddedilenler `git.push.rejected`), PAT'in ilk kullanımı (`pat.used`), ADMIN'in başkasının reposuna erişimi (`admin.repository.accessed`). Aktör türü `TOKEN` veya `SSH_KEY` ise hangi kimlik bilgisinin kullanıldığı kayıttadır. **Okumalar (`clone`/`fetch`) tek tek kaydedilmez**: bir PAT'in veya anahtarın sızdığı sürede hangi repoların okunduğu kesin bilinemez. Kullanıcının okuyabildiği tüm repolar okunmuş sayılmalıdır.

## 1. Sızan PAT veya SSH anahtarı

Örnek: token bir sohbet kanalına, bir log'a ya da bir repoya yapıştırıldı; özel anahtar kayıp bir dizüstündeydi.

**Durdur (dakikalar içinde):**

1. Kullanıcı ulaşılabilirse: PAT'i **Kişisel erişim token'ları**'ndan iptal eder, ya da anahtarı **SSH anahtarları**'ndan siler. Etki anında: API her istekte kontrol eder, sshd anahtarları her bağlantıda iç API'den okur.
2. Kullanıcıya ulaşılamıyorsa: ADMIN hesabı **askıya alır**. Bu, kullanıcının bütün PAT'lerini ve SSH anahtarlarını birden kapatır.
3. Sızıntı bir repodaysa (token metni commit'lendiyse): metni geçmişten temizlemek token'ı geçersiz kılmaz. Önce iptal, sonra temizlik. Token `tyrp_` ile başlar, sondaki sağlama toplamı sayesinde gitleaks gibi araçlar tanır.

**İncele:**

4. PAT için son kullanım zamanı token listesinde görünür; sızıntıdan sonra bir kullanım varsa olay ciddidir. IP'yi sunucu yöneticisi veritabanından okur (`SELECT name, last_used_at, last_used_ip FROM personal_access_tokens WHERE token_prefix = '…'`; önek, token'ın başındaki görünen kısımdır).
5. **Yönetim → Audit**, aktör = kullanıcı, tarih = sızıntıdan bu yana: `git.push` ve `TOKEN`/`SSH_KEY` aktörlü kayıtlar. Beklenmeyen push varsa ilgili repolarda dalları ve son commit'leri kontrol edin (repo sahipleriyle). Zorla push korumalı dallarda zaten reddedilir (`git.push.rejected`).
6. Askıya alındıysa, silinen anahtarların parmak izleri `user.suspended` kaydının `deletedSshKeys` alanındadır; `SSH_KEY` aktörlü kayıtlarla eşleştirin.

**Geri dön:**

7. Kullanıcı yeni bir PAT oluşturur (gereken en dar kapsam ve kısa süreyle) ya da yeni bir anahtar çifti üretip ekler. Askıya alındıysa ADMIN **Yeniden etkinleştir**; kullanıcının diğer PAT'leri ve anahtarları da gittiği için onları da yeniden oluşturması gerekir.
8. Kayıt: ne sızdı, ne zaman fark edildi, ne zaman iptal edildi, inceleme sonucu. Audit dışa aktarımını (CSV) olay kaydına ekleyin.

## 2. Hesap ele geçirme şüphesi

Belirtiler: kullanıcı tanımadığı bir oturum ya da push görür; tanımadığı bir SSH anahtarı veya PAT vardır; MFA'sının değiştirildiği bildirimi; başka bir yerden giriş yaptığını söyleyen kullanıcı.

**Durdur:**

1. ADMIN hesabı **hemen askıya alır**, gerekçeye olay numarasını yazar. Tüm oturumlar, PAT'ler ve SSH anahtarları bir anda kapanır; saldırganın eklemiş olabileceği anahtar da dahil (ADR-057). O anda süren bir Git aktarımı en fazla aktarım zaman aşımı kadar sürebilir.
2. Hesap bir ADMIN veya AUDITOR'sa (tüm repoları görebilir): bunu ciddi olay sayın; başka bir ADMIN askıya alır (bir ADMIN kendini askıya alamaz). Tek ADMIN o hesapsa, sunucuda yeni bir ADMIN oluşturulur. `admin-create` yalnızca etkin ADMIN yokken çalışır; ele geçirilen hesap askıya alınınca kullanılabilir hâle gelir ([INSTALL](../operations/INSTALL.md) §6).

**İncele** (askıdayken; kullanıcıyla birlikte):

3. **Yönetim → Audit**, aktör = kullanıcı, son 30 gün (ya da ilk şüpheli kayda kadar). Özellikle şunlar: `auth.login.succeeded` (IP, tarayıcı), `auth.mfa.disabled`/`enabled`/`recovery_code_used`, `auth.password.changed`, `pat.created`, `ssh_key.added`, `git.push`, `member.*`/`collaborator.*` (kendine veya başkasına yetki verdi mi), `repository.transferred`/`deleted`.
4. Yetki değişiklikleri varsa geri alın (üyelikler, ortak çalışanlar, dal korumaları). Silinen repo çöp kutusundaysa geri yüklenebilir.
5. Beklenmeyen push'lar: repo sahipleriyle dalları ve commit'leri gözden geçirin; istenmeyen değişikliği `git revert` ile, normal PR akışından geri alın. Dal koruma kuralları ADMIN dahil kimse için tek seferlik atlanmaz; korumasız bir dal zorla push'la bozulduysa doğru commit'e yeniden push edilir.
6. Hesap ADMIN idiyse ayrıca: `user.*` (yeni kullanıcı, rol değişimi, başka hesapların askıya alınması veya sıfırlanması) ve `admin.repository.accessed` kayıtları. Okunan repolar için yukarıdaki not geçerli: tüm repolar okunmuş sayılır.
7. Zincirin sağlam olduğunu doğrulayın (**Audit → Zinciri doğrula**). Çapa bulgusu varsa kayıtlarla oynanmış olabilir: [DISASTER_RECOVERY](../operations/DISASTER_RECOVERY.md) ve sunucu yöneticisi.

**Geri dön:**

8. Kullanıcının kimliği şirket içi prosedürle (yüz yüze ya da bilinen telefon) doğrulanır.
9. ADMIN, kullanıcı yanındayken (ya da telefondayken) arka arkaya: **MFA sıfırla** (gerekçe: olay numarası), **Yeniden etkinleştir**, **Parola sıfırlama bağlantısı oluştur**. Kullanıcı bağlantıyla **hemen** yeni parolasını belirler; bu, o ana kadar açılan tüm oturumları kapatır. Sonra MFA'yı yeniden kurar (ADMIN/AUDITOR için zorunlu), PAT'lerini ve SSH anahtarlarını yeniden oluşturur.

   Sıra bu, çünkü askıdaki kullanıcının sıfırlama bağlantısı çalışmaz. Yeniden etkinleştirmeyle parolanın değiştiği an arasında **eski parola hâlâ geçerlidir**; saldırgan parolayı biliyorsa bu birkaç dakikada girebilir. Bu yüzden:
   - Pencereyi kısa tutun: üç işlem ve parola belirleme aynı oturuşta yapılır.
   - Sonra kontrol edin: **Audit**'te yeniden etkinleştirmeden parola sıfırlamaya kadar `auth.login.succeeded`, `pat.created`, `ssh_key.added` olmamalı. Kullanıcının token ve anahtar listesinde yalnızca kendi yeni oluşturdukları bulunmalı (askıya alma hepsini silmişti; fazlası saldırganındır, hemen silinir ve olay 1. adımdan tekrarlanır).
10. Kullanıcının parolayı başka yerde de kullanıp kullanmadığı sorulur; kullanıyorsa oralarda da değiştirmesi istenir. Parola yaygın parola listesindeyse sistem zaten reddeder.
11. Kayıt: zaman çizelgesi (ilk şüpheli kayıt, fark edilme, askıya alma, geri dönüş), etkilenen repolar, yapılan geri almalar. Audit dışa aktarımını ekleyin.

## 3. Birden çok hesap ya da sunucu şüphesi

Birden çok hesap aynı anda etkilenmişse ya da secret'ların (veritabanı parolası, MFA anahtarı, iç SSH token'ı) sızdığından şüpheleniliyorsa sorun hesap düzeyinde değil sunucu düzeyindedir:

- Etkilenen hesapları askıya alın.
- Secret'ları döndürün ([INSTALL](../operations/INSTALL.md) §9). MFA anahtarının sızdığı düşünülüyorsa döndürmek yetmez: saldırgan eski anahtarla TOTP secret'larını önceden çözmüş olabilir. Tüm kullanıcıların MFA'sı sıfırlanıp yeniden kurulmalıdır.
- Sunucu ele geçirildiyse: [DISASTER_RECOVERY](../operations/DISASTER_RECOVERY.md) ile temiz bir sunucuya, olaydan önceki bir yedekle kurulum. Geri yüklemeden sonra tüm oturumlar kapatılır ve tüm parolalar ile PAT'ler sıfırlatılır.
