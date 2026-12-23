# Faz 11 Test Raporu: Issue Takibi

> **Tarih:** 2026-12-08 · **Kapsam:** P11-01 – P11-12 ([plan](PHASE_11_IMPLEMENTATION_PLAN.md), [ADR-058](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-058)) · **Durum:** Ürün sahibi onayladı (2026-12-08: "geliştirmelere devam edebilirsin")

## 1. Özet

Her repoda issue takibi var: issue açma, yorum, etiket, atama, kapatma nedeni ("tamamlandı" / "planlanmadı"), yeniden açma ve zaman çizelgesi.

- **Ortak numara:** Issue ve pull request'ler bir repoda tek sayaçtan numara alıyor (`#12` ya issue ya PR'dır). Yanlış türün adresi doğru sayfaya yönlendiriyor.
- **PR'dan kapatma:** PR açıklamasındaki `closes #N` (ayrıca `fixes`, `resolves`, `kapatır`; kod içindekiler sayılmaz) issue'yu PR'a bağlıyor. PR varsayılan dala merge edilince (web merge'i veya doğrudan push) issue "tamamlandı" olarak kapanıyor.
- **Yetkiler:**
  - `REPORTER` issue açar ve yorum yapar, kendi issue'sunu düzenleyip kapatır.
  - `DEVELOPER` etiketler, atar, herkesin issue'sunu kapatır.
  - `MAINTAINER` etiket tanımlarını yönetir.
  - Arşivli repoda yazma yok.
- **Arayüz (ürün sahibinin maketlerden seçimi):**
  - Terim "Issue'lar"; menüde açık sayısıyla.
  - Liste **bölünmüş görünüm (gelen kutusu gibi)**: solda dar liste, sağda seçili issue. Ürün sahibi önce üstte filtre çubuklu tek listeyi seçti, gördükten sonra bu seçeneğe geçti.
  - Issue sayfası solda sohbet, sağda özellik paneli.
  - Ayrıca etiketler sayfası, panoda "Bana atanan issue'lar" ve Markdown'da `#N` bağlantıları.
- **Bildirim ve e-posta:** Yazar, atananlar ve önceki yorumculara gidiyor; eylemi yapana gitmiyor; repoyu artık okuyamayana gitmiyor. E-posta tercihe uyuyor, metin taşımıyor.
- **Audit ve hız sınırı:** Audit kayıtları gövde içermiyor. Kullanıcı başına dakikada 30 issue/yorum sınırı var.

Migration: `20261208150000_phase11_issues` (PR sayacı yeniden adlandırıldı, sıfırlanmadı). Yeni npm bağımlılığı yok. Etiket renkleri `style` özniteliği yerine CSSOM ile veriliyor; CSP'de `unsafe-inline` yok.

| Paket | Test | Sonuç |
|---|---|---|
| `scripts` (yasak API denetleyicisi) | 6 | ✅ 6/6 |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `packages/shared` (Faz 11: +25) | 212 | ✅ 212/212 |
| `apps/api` unit (Faz 11: +27; rol × izin matrisi, route kapsama, e-posta şablonları) | 476 | ✅ 476/476 |
| `apps/api` e2e (gerçek PostgreSQL `tayyar_test`, gerçek `git`; Faz 11: +34, 3 yeni dosya) | 602 | ✅ 602/602 (50 dosya) |
| `apps/web` (Faz 11: +19) | 343 | ✅ 343/343 |
| Tarayıcı duman testi (geliştirme, Chrome) | 31 adım | ✅ 31/31, CSP ihlali 0, beklenmeyen konsol hatası 0 |
| Tarayıcı duman testi (HTTPS staging) | 32 adım | ✅ 32/32, CSP ihlali 0, beklenmeyen konsol hatası 0 |
| Staging yedek/geri yükleme (DR tatbikatı) | §4 | ✅ issue verisi aynı, geri yüklemeden çalışır duruma 27 sn |
| Demo verisi (`pnpm db:seed:demo`, boş veritabanı) | – | ✅ |

`pnpm lint` (yasak API kontrolü dahil), `pnpm typecheck`, `pnpm db:drift` ("No difference detected") ve `pnpm build` temiz. CI son commit'lerde yeşil.

## 2. Tamamlanma kriterleri (K1–K9)

| # | Kriter | Kanıt | Sonuç |
|---|---|---|---|
| K1 | Roller, `404`, arşivde `403` | e2e "roles (K1)": REPORTER açar, etiket/atama veremez; yalnızca yazar veya `issue.triage` düzenler/kapatır/yeniden açar; repoyu göremeyen her uçta `404`; arşivli repoda her yazma `403`, okuma çalışır. Etiket tanımları yalnızca MAINTAINER. Unit: rol × izin matrisi (`issue.create` REPORTER, `issue.triage` DEVELOPER). Web: izne göre düğmeler (bileşen testleri) | ✅ |
| K2 | Numaralar tekil, ardışık; eşzamanlılık | e2e: issue ve PR aynı sayaçtan, her detay diğerine yönlendirir (`is_issue` / `is_pull_request`); eşzamanlı oluşturmada numara tekrar kullanılmaz. Şema e2e: repo başına tekil numara, sayaç yeniden adlandırıldı (sıfırlanmadı). Duman testi: issue adresi PR numarasıyla PR'a, PR adresi issue numarasıyla issue'ya gider | ✅ |
| K3 | Filtreler, sayılar, sayfa 25 | e2e "list (K3)": etiketler VE ile ve harf duyarsız, bilinmeyen etiket boş; atanan (`none` dahil), yazar; metin aramasında `%`, `_`, `\` harfiyen; dört sıralama; sayılar diğer filtrelerle; 25'lik sayfalar; tek harflik arama `400`. Panoda "Bana atananlar" yalnızca hâlâ okunabilen repolardan | ✅ |
| K4 | `closes #N` ile kapanma | e2e (issue-links, 4 test): web merge'i varsayılan dala bağlı issue'ları merge eden adına "tamamlandı" kapatır (olay, audit, bildirim); açıklama düzenlenince bağlar yeniden yazılır; başka dala merge hiçbir şey kapatmaz; doğrudan push ile algılanan merge de kapatır; elle kapatılmış issue olduğu gibi kalır. Başka repo numarası, PR numarası ve kod içindeki metin bağ sayılmaz. Unit: anahtar kelime ayrıştırma. Duman testi ve demo verisi: merge sonrası issue kapandı | ✅ |
| K5 | Zaman çizelgesi | e2e: olaylar yalnızca değişiklik olunca (etiket ekle/kaldır, atama, başlık, kapatma nedeni, yeniden açma, referans, PR ile kapanma) ve sırayla; yorumlar araya karışır; silinen yorum yer tutar. Şema: olay türleri sabit liste, uygulama olayları değiştiremez/silemez | ✅ |
| K6 | Bildirim alıcıları, e-posta | e2e: atama yeni atanana; yorum yazar, atananlar ve önceki yorumculara; eylemi yapana yok; askıdaki atanan işaretli kalır ama bildirim almaz. E-posta e2e (SMTP): atama ve yorum e-postası tercihi açık olana gider, issue sayfasına bağlanır, gövde ve yorum metni yok; tercihi kapalı kullanıcı yalnızca uygulamada bildirim alır | ✅ |
| K7 | Audit | e2e: `issue.created/updated/closed/reopened/comment_deleted`, `label.created/updated/deleted`; metadata'da gövde yok (yalnızca numara, alan adları, neden). Duman testinde audit zinciri doğrulandı (issue kayıtlarından sonra) | ✅ |
| K8 | Maketle uyumlu arayüz, bileşen testleri, 0 CSP ihlali | Ürün sahibinin seçimleri (terim, bölünmüş liste, sağ panelli issue sayfası) uygulandı. Bileşen testleri 19 (liste, seçim, dar ekran, yeni issue, issue sayfası, kapatma nedeni, etiket/atama, yönlendirme, etiket sayfası, pano, `#N`, menü sayacı). XSS: başlık, gövde, yorum ve olaylar metin veya temizlenmiş Markdown. Duman testi: 0 CSP ihlali (geliştirme ve staging) | ✅ |
| K9 | Faz 1–10 testleri, CI, staging, yedek/geri yükleme | Tüm eski testler geçiyor; CI yeşil. Staging: yığın yeni migration'la açıldı (§3). Yedekten yeniden kurulumda issue verisi aynı (§4) | ✅ |

## 3. Duman testi

`apps/web/scripts/ui-smoke.mjs` issue akışıyla genişletildi:

1. Repo sahibi önerilen etiketleri ekler.
2. Başlığında ve gövdesinde XSS yükü olan bir issue'yu "hata" etiketiyle açar. Başlık metin olarak görünür; `script`, `img` ve `javascript:` bağlantısı yok.
3. Yeni DEVELOPER'ı kenar panelinden atar.
4. Bölünmüş liste issue'yu sağda açar; etiket filtresi çalışır; menüde "1 açık" görünür.
5. PR açıklamasına `closes #N` yazılır. PR'daki `#N` bağlantısı issue'ya gider, issue "Bağlı pull request'ler"de PR'ı gösterir, numara yönlendirmeleri iki yönde de çalışır.
6. Atanan DEVELOPER issue'yu panosunda görür.
7. Onayla merge edilen PR issue'yu "tamamlandı" olarak kapatır (zaman çizelgesinde "PR ile kapandı").
8. Atanan yorum yapar (Markdown), yeniden açar, elle kapatır.

| Ortam | Sonuç |
|---|---|
| Geliştirme (`next start` + API, Mailpit) | 31/31 adım, CSP ihlali 0, beklenmeyen konsol hatası 0 (önce A düzeniyle, sonra bölünmüş görünümle iki koşu) |
| Staging (HTTPS, Git HTTPS ve SSH) | 32/32 adım (Git HTTPS ve SSH ile clone/push dahil), CSP ihlali 0, beklenmeyen konsol hatası 0; imajlar yeni koddan yeniden derlendi |

Staging'de `migrate` işi `20261208150000_phase11_issues`'ı uyguladı ("All migrations have been successfully applied"). Yığın sağlıklı açıldı.

## 4. Yedek ve geri yükleme (K9)

Faz 10 DR tatbikatı ([DISASTER_RECOVERY](../operations/DISASTER_RECOVERY.md) §4) staging'de, duman testinin issue verisi üzerinde yeniden yapıldı: yedek alındı, yığın, volume'lar ve secret'lar (iki saklı anahtar hariç) silindi, yeni kurulum yapıldı, yedek geri yüklendi.

Tatbikattan önce ve sonra her issue tablosunun satır sayısı ve içerik özeti (md5) alındı: `issues`, `labels`, `issue_labels`, `issue_assignees`, `issue_comments`, `issue_events` ve repoların ortak sayacı (`next_number`). Hepsi aynı çıktı.

| Adım | Sonuç |
|---|---|
| Yedek doğrulama | veritabanı ve 5 bundle doğrulandı |
| Geri yükleme | 5 repo geri yüklendi (4 boş), fsck hatası 0, uzlaştırma temiz |
| Migration | "No pending migrations to apply." |
| Doğrulama | giriş + TOTP (MFA anahtarı saklı sırrı çözüyor), audit zinciri sağlam (101 kayıt, çapa bulgusu 0), HTTPS clone ve fsck, aynı SSH host anahtarı |
| Issue verisi | 7 tablo/sayaç özetinin hepsi aynı |
| Süre | geri yüklemeden çalışır duruma 27 sn, toplam 55 sn |

## 5. Demo verisi

`pnpm db:seed:demo` boş bir veritabanında (geliştirme modunda, API üzerinden) çalıştı. `musteri-portali/web` reposunda sonuç:

- Önerilen etiketler ve "erişilebilirlik" etiketi.
- 5 issue:
  - #1 "Giriş ekranı" PR'ının (`Fixes #1`) merge'üyle tamamlandı olarak kapandı.
  - #2 açık "Koyu tema" PR'ına (`Closes #2`) bağlı.
  - #3 elle "tamamlandı", #4 "planlanmadı" olarak kapatıldı.
  - #5 açık ve atanmamış.
- Yorumlar ve atamalar.

PR'lar #6 ve #7 numarasını aldı (ortak sayaç).

## 6. Bulunan ve düzeltilen

| Bulgu | Düzeltme |
|---|---|
| Kapatma isteğindeki `reason` alanı, yetki koruyucusunun ADMIN gerekçe alanıyla çakıştı (`400 reason_not_applicable`) | Alan `closeReason` oldu |
| PostgreSQL `lower('ACİL')` "acil" verir; uygulama tarafı karşılaştırma farklıydı | Ad karşılaştırması `İ`'yi aynı katlıyor; tekil index son savunma (`409 label_exists`) |
| Başlık aramasında `%1` başka başlıklarla eşleşiyordu | `\`, `%`, `_` kaçırılıyor |
| Menü sayacı `span` üzerinde `aria-label` ile okunuyordu (ekran okuyucular güvenilir okumaz) | Görünen sayı `aria-hidden`, ekran okuyucuya "Issue'lar, 3 açık" |
| Yerel e2e veritabanı hiç temizlenmiyor; birikmiş 880 etkin ADMIN yüzünden alarm testi 5 sn'yi aştı (CI her koşuda boş veritabanı kullandığı için etkilenmiyor) | Yerel test veritabanı silindi; e2e kurulumu onu yeniden oluşturur. Kod değişikliği gerekmedi |

## 7. Bilinen sınırlar

- Issue'lar repolar arası taşınamaz; şablon, kilometre taşı ve proje panosu yok (ADR-058 kapsam dışı).
- Dar ekranda bölünmüş görünüm sırayla çalışır (liste ↔ issue); gizli sağ bölme yine de ilk issue'yu yükler (tek istek).
- Metin araması yalnızca başlıkta ve en az 2 karakter; büyük repolarda gerekirse ileride `pg_trgm` (ADR ile).
