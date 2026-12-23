# Bağımsız güvenlik incelemesi (2026-12-14)

Canlıya geçiş öncesi, kodu yazandan bağımsız dört inceleme yapıldı: yetkilendirme, Git/CI/Pages, web oturumu, bilgi sızıntısı. Kritik ya da yüksek önemde bulgu çıkmadı. Aşağıdaki bulgular düzeltildi. Her düzeltmenin testi var; mümkün olanlar düzeltme olmadan kırıldığı görülerek doğrulandı.

## Düzeltilenler

| Bulgu | Etki | Düzeltme | Kanıt |
|---|---|---|---|
| Girişten sonraki `next` yönlendirmesi `/\evil.com` gibi değerleri kabul ediyordu | Açık yönlendirme (oltalama) | `safeNextPath` URL'yi çözüp kökeni karşılaştırır (`8a7f01a`) | web `api.test` |
| Pages erişim kodu: yok olan site 404, yetkisiz site 403 dönüyordu | Özel sitelerin varlığı anlaşılabiliyordu | İkisi de 404 (`8a7f01a`) | e2e `pages-site`, web `pages-auth` |
| API yanıtlarında önbellek başlığı yoktu | Paylaşılan bilgisayarda tarayıcı önbelleğinde veri kalabiliyordu | Varsayılan `Cache-Control: no-store` (`8a7f01a`) | e2e `security-phase9` |
| Silinen repo için bildirim gidebiliyordu | Silinmiş içeriğin adı e-postada | `RepositoryReaders.ofRepository` silinmiş repo ve projede kimseyi döndürmez (`8a7f01a`) | e2e `notification-email` |
| ADMIN, yönetici yetkisiyle bir repoyu kendi ad alanına taşıyabiliyordu | Yönetici yetkisiyle kendine repo sahipliği | Hedefte kendi rolü varsa `403 override_self_target` (`8a7f01a`) | e2e `repos` |
| Arşivlenmiş repoda secret taraması ve şablon ayarı değiştirilebiliyordu; CI secret silme repo kilidini almıyordu | Arşiv "salt okunur" sözü delinebiliyordu | `repository_archived`; silmede `lockRepository` (`8a7f01a`) | e2e `repos` |
| Yetki kapsamı testi 15 controller'ı biliyordu | Yeni bir rota yetki kontrolsüz kalabilirdi | Test controller'ları kendisi bulur (23 controller, 145 test) (`8a7f01a`) | unit `route-coverage` |
| Runner, işin log çıktısını sınırsız kuyruğa alıyordu | `yes` gibi bir adım runner'ı (256 MB) bellekten düşürüp üzerindeki tüm işleri öldürebiliyordu | 4 MB iş log sınırından sonrası runner'da da atılır (`366d8ce`) | unit `log-sender` |
| CI işi sunucu diskini doldurabiliyordu | Veritabanı ve repolar aynı diskte: herkes için kesinti | Runner kabın yazdığını 15 sn'de bir ölçer, `CI_JOB_DISK_MB` (varsayılan 10 GB) aşılınca işi durdurur (`366d8ce`) | unit `job`, gerçek Docker ile entegrasyon (600 MB / 512 MB sınır) |
| Secret taraması merge commit'lerini atlıyordu | Çakışma çözerken eklenen anahtar taranmadan push edilebiliyordu | `git log --cc`; yalnızca merge'ün kendi yazdığı satırlar taranır (`408a380`) | e2e `secret-scan` (düzeltme olmadan kırılıyor), unit `added-lines` |
| Tarayıcı commit'i git'in fsck kontrolünden geçmiyordu | Windows/macOS'ta `.git` sayılan adlar (`.git.`, `git~1`, görünmez karakterli `.git`) ve içeriği denetlenmeyen `.gitmodules` yazılabiliyordu | `writablePath` bunları git'in kurallarıyla reddeder; ADR-067 §7 (`6c32c74`) | unit `edit`, e2e `web-edit` P9 |

## Ürün kararları ([ADR-075](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-075))

| Bulgu | Karar | Uygulama |
|---|---|---|
| W3: Parola sıfırlanınca PAT'ler ve SSH anahtarları geçerli kalıyordu | Sıfırlamada iptal + yeni kimlik bilgisinde e-posta | Sıfırlama token'ları iptal eder, SSH anahtarlarını siler; eski parolayla değişiklik dokunmaz; `credential_added` e-postası. e2e `forgot-password` (düzeltme olmadan kırılıyor), unit `email-templates` |
| G4: Silmeye izin verilen "PR zorunlu" dal silinip PR'sız içerikle yeniden oluşturulabiliyordu | Yeniden oluşturmayı engelle | Böyle bir dalı yalnızca Maintainer ve üstü oluşturur (`creation`). e2e `branch-protection` G4 (düzeltme olmadan kırılıyor), unit `protection` |
| W2: Giriş kilidi kullanıcı adı ile e-postanın eşleştiğini belli edebiliyor | Olduğu gibi bırak | Belgelendi |
| CI secret'larını Developer okuyabilir; `api:write` PAT kod değiştirebilir | Belgele, değiştirme | CI secret kartı ve Yardım'da uyarı |

## Düşük önemde, şimdilik bırakılanlar

- Kuyruktaki e-postada gönderim anında erişim yeniden denetlenmiyor; alıcılar bildirim oluşturulurken süzülüyor (`RepositoryReaders`). Oluşturma ile gönderim arasında erişimi kaldırılan kişi o tek e-postayı alabilir.
- Üye listeleri üyenin hesap durumunu (ör. askıda) gösteriyor; listeyi yalnızca o projeyi ya da repoyu görebilenler görüyor.
- Pages'te HTML her istekte yeniden doğrulanıyor (`private, no-cache`), diğer dosyalar tarayıcıda 5 dakika saklanıyor (`private, max-age=300`). Erişimi kaldırılan kişi, daha önce açtığı bir görseli en çok 5 dakika daha görebilir.
