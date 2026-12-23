# Faz 14 Test Raporu: Repo Şablonları

> **Tarih:** 2026-12-12 · **Kapsam:** P14-01 – P14-07 ([plan](PHASE_14_IMPLEMENTATION_PLAN.md), [ADR-065](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-065)) · **Durum:** Ürün sahibi onayladı (2026-12-13)

## 1. Özet

Bir repo, ayarlarındaki "Şablon" kartından şablon olarak işaretlenebiliyor. Yeni repo bu şablondan, temiz bir geçmişle başlıyor.

- **Kapsam (`template_scope`):**
  - **Şablon değil:** varsayılan.
  - **Şablon:** repoyu okuyabilenler kullanır.
  - **Kurumsal şablon:** herkes kullanır. Yalnızca sistem ADMIN'i açar. Üyeyse repo ayarlarından açar. Üye değilse aynı kart gerekçe sorar ve yalnızca bu alanı değiştiren yönetim ucu çağrılır: `PUT /v1/admin/repos/:ns/:repo/template`, audit'te override olarak; ayarlar genel olarak override'a açılmadı. Kapsamı daraltmak repo yöneticisine de açık. Her değişiklik `repository.template_changed` olarak audit'e yazılıyor.
- **Şablondan oluşturma:** şablonun varsayılan dalındaki son ağaç, tek bir `Initial commit` olarak kopyalanıyor (yazar: oluşturan kişi).
  - Yöntem: şablonda `rev-list --objects <ağaç>`, sonra bu nesneler `pack-objects` ile yeni reponun `tmp/` dizinine yazılıyor, ardından `commit-tree` ve `update-ref` çalışıyor.
  - Şablonun eski commit'lerindeki dosyalar (silinmiş bir secret dahil) yeni repoya nesne olarak bile girmiyor.
  - Boyut sınırı 200 MB (`rev-list --disk-usage`).
  - Allowlist'e yalnızca `pack-objects` eklendi.
- **Erişim:**
  - Kullanılabilen şablonlar: üyesi olunan şablonlar ve kurumsal şablonlar.
  - ADMIN/AUDITOR'ın sistem genelindeki okuma yetkisi şablon için sayılmıyor.
  - Erişilemeyen şablon ile var olmayan şablon aynı yanıtı alıyor (`404 template_not_found`).
  - Kurumsal şablonu kullanan kişi repoyu gezemiyor (`404`).
- **Başlangıç `.gitignore`:** Node.js (Next.js, Vite, React dahil) ve Python. İkisi de `.env` dosyalarını dışarıda bırakıyor (`.env.example` hariç). README ile aynı ilk commit'e giriyor.
- **Arayüz:**
  - Yeni repo formunda "Şablon" seçimi var: kurumsal şablonlar ve erişiminiz olan şablonlar ayrı gruplarda. Şablon seçilince README ve `.gitignore` seçenekleri yerini bir açıklama notuna bırakıyor. `?template=` adresi seçimi hazır getiriyor; bilinmeyen bir şablon için uyarı çıkıyor.
  - Şablon reposunun başlığında "Şablon" / "Kurumsal şablon" rozeti ve "Bu şablonu kullan" düğmesi var.
  - Repo listesinde rozet var.
  - Ayarlarda "Şablon" kartı var. "Kurumsal şablon" seçeneği ADMIN olmayana kapalı; seçilince onay sorusu çıkıyor.

Migration: `20261212120000_phase14_repo_templates` (`TemplateScope` enum, `repositories.template_scope`, NULL = şablon değil). Yeni bağımlılık yok.

| Paket | Test | Sonuç |
|---|---|---|
| `packages/shared` (Faz 14: +15; şablon adı, `.gitignore` seçimi, şablon ile README birlikte seçilemez, `templateScope`) | 295 | ✅ 295/295 |
| `apps/api` unit (Faz 14: +5; gerçek `git` ile ağaç kopyalama, geçmiş nesnesinin taşınmadığı, boş şablon, sınır) | 554 | ✅ 554/554 |
| `apps/api` e2e (gerçek PostgreSQL ve `git`; Faz 14: +6, 1 yeni dosya) | 664 | ✅ 662/662, 2 atlandı (Docker testleri, önceki fazlardaki gibi); tek tam koşu |
| `apps/runner` | 40 | ✅ 36/36, 4 atlandı (Docker'sız) |
| `apps/web` (Faz 14: +6; form, ayar kartı, üye olmayan ADMIN'in gerekçeli değişikliği, rozet ve düğme, liste rozeti) | 374 | ✅ 374/374 |
| Tarayıcı duman testi (geliştirme, Chrome; şablon adımı eklendi) | 34 adım | ✅ 34/34, CSP ihlali 0 |
| gitleaks (yeni dosyalar) | – | ✅ bulgu yok |

**e2e notu:** İlk tam koşular makinedeki başka iş yükleri altında yapıldı (yük ortalaması 28–47). 48 test 5 sn / 10 sn zaman aşımına düştü, 6 test de bunların zincirleme etkisiyle başarısız oldu; hiçbiri şablon koduna dokunmuyordu. Yük düşünce (yaklaşık 5) yapılan son tam koşu tek seferde geçti: 662/662, 2 atlandı. Bu koşu ADMIN yönetim ucu eklendikten sonra yapıldı.

**Duman testi notu:** ilk koşuda yeni adım, yeni reponun sayfasında "Bu şablonu kullan" bağlantısını buldu. Sebep üründe değil testteydi: `cacheComponents` önceki sayfayı (şablon reposu) gizli olarak DOM'da tutuyor. Kontrol yalnızca görünür bağlantılara bakacak şekilde düzeltildi (`checkVisibility()`); ikinci koşu 34/34 geçti.

## 2. Çıkış kriterleri

| # | Kriter | Kanıt |
|---|---|---|
| N1 | Şablondan oluşturulan repo şablonun varsayılan dalındaki dosyaları içerir; tek commit, yazar oluşturan kişi | e2e `N1, N2, N7` (farklı varsayılan dal `trunk`, tek ref, `fsck --strict`); birim; duman testi (çok commit'li `ui-repo`'dan kopya tek commit, ebeveynsiz) |
| N2 | Şablonun geçmişindeki dosyalar yeni repoda nesne olarak bulunmaz | e2e ve birim (`cat-file -e <eski blob>` başarısız) |
| N3 | Erişimi olmayan kişi `MEMBERS` şablonu kullanamaz ve listede görmez; `404` bulunamayanla aynı | e2e `N3` (yabancı ve üye olmayan ADMIN; ortak çalışan kullanabilir; işaret kalkınca kullanılamaz) |
| N4 | `EVERYONE` şablonu herkes kullanır ama repoyu gezemez; yalnızca ADMIN `EVERYONE` yapar | e2e `N4` (proje sahibine 403, üye olmayan ADMIN'e PATCH 403, üye ADMIN açar; yönetim ucu: gerekçesiz 400, ADMIN olmayana 403, olmayan repo 404, üye olmayan ADMIN gerekçeyle değiştirir ve audit'te `adminOverride`; kurumsal olanlar listede önce; kullanan kişiye şablon repo 404; daraltma); web bileşen testi; duman testi |
| N5 | Boş, silinmiş veya sınırı aşan şablon anlaşılır hatayla reddedilir, diskte artık kalmaz | e2e `N5` (boş: 409, satır ve dizin yok, `tmp/` boş; silinmiş: 404); sınır: birim (`too_large`, nesne yazılmadı) |
| N6 | `.gitignore` seçimi ilk commit'e girer; şablonla birlikte seçilemez | e2e `N6`; shared birim; web bileşen testi |
| N7 | İşaret değişikliği ve şablondan oluşturma audit'te | e2e (`repository.template_changed` önceki/yeni kapsamla, `repository.created` içinde `template` ve `gitignore`) |
| N8 | Duman testinde şablondan oluşturma, 0 CSP ihlali | duman testi 34/34 |

## 3. Bilinen sınırlar

- **ADR-025'e bilinçli istisna:** kurumsal şablonun son dosyaları herkesin kopyalayabileceği hâle gelir; şablona gizli bilgi konmamalı (ADR-065, Sonuçlar). Onay sorusu bunu söylüyor.
- Şablondan gelen içerik Faz 13 taramasından geçmiyor (platformun kendi commit'i); şablonun kendisine yapılan push'lar taranmıştı.
- Şablondan oluşturma CI'ı tetiklemiyor; ilk push'ta çalışır.
- Kapsam dışı: tüm dalları kopyalama, dosyalarda değişken yerine koyma, şablondaki sonraki değişiklikleri eski repolara taşıma, lisans dosyası seçimi.
