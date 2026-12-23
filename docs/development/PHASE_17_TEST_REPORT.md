# Faz 17 Test Raporu: Kod içinde arama

> **Tarih:** 2026-12-13 · **Kapsam:** P17-01 – P17-10 ([plan](PHASE_17_IMPLEMENTATION_PLAN.md), [ADR-068](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-068), GitHub issue #3) · **Durum:** Ürün sahibi onayladı (2026-12-13: "Onaylıyorum, #4'e geç")

## 1. Özet

Kullanıcı, erişebildiği repoların varsayılan dalındaki kodda arama yapabiliyor. Arama bir repo içinde ya da üyesi olduğu tüm repolarda çalışıyor; sonuçta dosya, satır ve vurgulu eşleşme görünüyor.

- **Arayüz:**
  - **Üst çubukta arama kutusu:** `/` tuşuyla açılıyor.
    - Repo içindeyken liste sırası: "<terim> — bu repoda", "<terim> — tüm repolar", adı uyan ilk 5 dosya.
    - 768 pikselden dar ekranda kutu yerine büyüteç var. `/` tuşu arama sayfasını repo kapsamıyla açıyor.
  - **Sonuç sayfası `/search`:**
    - Solda repo ve dil filtreleri, sayılarıyla. Tıklanınca `repo:` ya da `lang:` niteleyicisi ekleniyor veya kalkıyor.
    - Sağda dosya kartları: eşleşen satırlar önceki ve sonraki satırla gösteriliyor, eşleşme `<mark>` ile vurgulanıyor. İçerik hep metin olarak çiziliyor.
    - Satır numarası dosyada o satıra götürüyor; satır vurgulanıyor ve oraya kaydırılıyor.
    - **Aa** düğmesi (`case:yes`), sayfalama, "dizinleniyor" ve "kısmi dizin" notları, Türkçe hata mesajları.
  - **Dosyaya git:** repo kod sayfasında düğme ve `t` kısayolu. Gösterilen dal, etiket ya da commit'in yollarını yazdıkça süzüyor; dizinden bağımsız.
  - **Yönetici sistem sayfası:** "Kod araması" kartı.
    - Dizinli, kuyrukta ve hatalı repo sayıları, dosya sayısı, diskte kapladığı yer, hata nedenleri.
    - **Dizini yeniden kur** düğmesi yalnızca ADMIN'de.
    - Arama kapalıysa kart bunu söylüyor; arama kutusu da gizleniyor. Arayüz bunu oturum yanıtındaki `features.codeSearch` alanından öğreniyor.
- **API:**
  - `GET /api/v1/search/code`: genel arama. `api:read` token'ıyla da çalışıyor.
  - `GET /api/v1/repos/:ns/:repo/search/code` ve `…/paths?ref=`: `repository.read` gerekiyor.
  - `GET /api/v1/admin/code-search` (ADMIN, AUDITOR) ve `POST …/rebuild` (ADMIN, audit `code_search.rebuild_requested`).
  - **Erişim:** kapsamdaki repo kimlikleri her sorguda Prisma filtresiyle bulunuyor. Genel aramada bu, üyelikler (ADMIN/AUDITOR dahil); repo içinde `repository.read`. Dizinde başka bir yetki kopyası yok.
  - **Sorgu:** tek, parametreli SQL. Terimler `LIKE` için kaçışlanıyor. `statement_timeout` sınırı (5 sn) aşılırsa `503 search_timeout` dönüyor.
- **Dizin:**
  - PostgreSQL `pg_trgm` (GIN) üzerinde `code_search_files` ve kuyruk tablosu `code_search_repos`.
  - Dizinleyici varsayılan dalı `ls-tree` ile listeliyor, blob OID'lerini dizindekilerle karşılaştırıyor ve yalnızca değişen dosyaları `cat-file --batch` ile okuyor.
  - Push, web commit'i, merge, repo oluşturma ve varsayılan dal değişikliği repoyu kuyruğa alıyor. İş birkaç saniyede bir çalışıyor; ayrıca 10 dakikada bir eksikleri tarıyor.
  - Dizine girmeyenler: ikili, büyük, minify, vendor, kilit, `.env` ve anahtar dosyaları. Repo sınırları aşılırsa dizin "kısmi" işaretleniyor.
  - Dizin verisi yedeğe alınmıyor; geri yüklemeden sonra baştan kuruluyor.
- **Ölçüm betiği `scripts/code-search-bench.mjs`:** sabit tohumdan sentetik kod üretiyor, API ve git üzerinden gönderiyor, dizini bekliyor, sorgu başına p50/p95 ölçüyor. Gerçek veri yok; yalnızca yerel kurulumda çalışıyor.

Migration: `20261213160000_phase17_code_search` (`pg_trgm` eklentisi, iki tablo, CHECK kısıtları). Yeni npm bağımlılığı yok.

| Paket | Test | Sonuç |
|---|---|---|
| `packages/shared` (Faz 17: sorgu dili, dışlanan yollar, diller, şemalar) | 374 | ✅ 374/374 |
| `apps/api` unit (Faz 17: dizinlenebilir metin, vurgu parçaları, zaman aşımı → `503`, yönetici uç kapsamı) | 619 | ✅ 619/619 |
| `apps/api` e2e (gerçek PostgreSQL ve `git`; Faz 17: `code-search` 10 test) | 714 | ✅ 712/712, 2 atlandı (63 dosya) |
| `apps/runner` | 44 | ✅ 39/39, 5 atlandı (Docker'sız) |
| `apps/web` (Faz 17: adresler, niteleyiciler, vurgu, dosya süzme 5; sonuç sayfası 6; arama kutusu 4; dosyaya git 2; satır işareti 1; yönetici kartı 1; üst çubuk 1) | 427 | ✅ 427/427 |
| `pnpm lint`, `typecheck`, yasak API denetimi | – | ✅ temiz |
| Tarayıcı duman testi (geliştirme, Chrome; Faz 17 adımları eklendi) | 41 adım | ✅ 41/41, CSP ihlali 0 |
| Tarayıcı duman testi (HTTPS staging) | 42 adım | ✅ 42/42, CSP ihlali 0 |
| Performans (staging, 100 repo / 1 GB sentetik kod) | 320 istek | ✅ p95 972 ms (hedef < 2000 ms) |
| `pnpm db:drift`, `pnpm build` | – | ✅ fark yok, derleme temiz |
| gitleaks (Faz 17 commit'leri) | – | ✅ bulgu yok |

## 2. Performans ölçümü (S9)

Staging (HTTPS, Nginx üzerinden) ölçüldü:

- **Veri:** ADMIN'in sahip olduğu 100 repo, her biri ~10 MB ve ~1270 dosya. Toplam 126.960 dosya, 1000 MB metin. Kod sabit tohumdan üretildi: TypeScript, Python, Go, Java, Markdown ve SQL kalıpları, uydurma kelimeler.
- **Dizinleme:** gönderimle aynı hızda ilerledi. Son push'tan 10 sn sonra 123 reponun hepsi hazırdı (100 ölçüm reposu ve staging'deki eski repolar).
- **Diskte:** toplam 669 MB.
  - TOAST ile sıkıştırılmış içerik ~500 MB.
  - İndeksler 146 MB: içerik trigram indeksi 121 MB, yol trigram indeksi 15 MB.
- **Sorgular:** her biri 20 kez sırayla çalıştırıldı; süreler istemciden ölçüldü.

| Sorgu | Sonuç | p50 | p95 |
|---|---|---|---|
| sık kelime (her dosyada) | 1000+ | 165 ms | 195 ms |
| orta sıklıkta | 1000+ | 189 ms | 202 ms |
| seyrek kelime | 1000+ | 998 ms | 1083 ms |
| nadir (repo başına 3 dosya) | 294 | 28 ms | 31 ms |
| çok nadir | 3 | 6 ms | 9 ms |
| tek dosyada | 1 | 5 ms | 5 ms |
| iki kelime | 1000+ | 782 ms | 907 ms |
| tam ifade (`"return false"`) | 1000+ | 80 ms | 85 ms |
| sık + `ext:py` | 1000+ | 563 ms | 608 ms |
| orta + `lang:go` | 1000+ | 172 ms | 178 ms |
| sık + `path:docs/` | 1000+ | 143 ms | 146 ms |
| `case:yes` | 1000+ | 154 ms | 156 ms |
| `repo:` niteleyici | 1000+ | 148 ms | 152 ms |
| repo içinde kısa terim (2 harf) | 1000+ | 141 ms | 150 ms |
| sonuçsuz | 0 | 4 ms | 8 ms |
| 2. sayfa | 1000+ | 139 ms | 141 ms |
| **Toplam (320 istek)** | | **147 ms** | **972 ms** |

**Ölçümün bulduğu hata ve düzeltmesi:** ilk ölçümde sık bir kelime 5 sn sınırını aşıp `503` döndü.

- **Neden:** sayfa sorgusu, eşleşen 127 bin dosyanın hepsini sıralıyor; bunun için bütün dizini okuyordu.
- **Düzeltme:** sayfa artık bulunan ilk 1001 eşleşme arasında sıralanıyor. Sayım 1000'i aşarsa yolunda terim geçen ilk 1001 eşleşme de bu kümeye ekleniyor ve başa geliyor. İçerik yalnızca gösterilen 20 dosya için okunuyor.
- **Görünür etki:** sayım ve yan filtreler zaten ilk 1001 eşleşmeden hesaplanıyordu ve "1000+" gösteriliyordu; arayüzde fark yok.
- **Kayıt:** ADR-068 §7'ye yazıldı. e2e testi, ilk 1001'in dışında kalan ama yolunda terim geçen dosyanın başa geldiğini doğruluyor.

**Ölçümün sınırları:**

- **Sentetik dağarcık dar:** kelimeler 24 heceden üretildi. Gerçek kodda ayrı trigram sayısı çok daha fazla olur. Bu yüzden trigram indeksi muhtemelen daha büyük (ADR riski: kodun 2–3 katı), "seyrek kelime" türü sorgular muhtemelen daha hızlı olur.
- **Tek kullanıcı:** istekler sırayla gönderildi. Eşzamanlı kullanıcı yükü ölçülmedi.

## 3. Çıkış kriterleri

| # | Kriter | Kanıt |
|---|---|---|
| S1 | Repo içinde ve tüm repolarda arama dosya, satır ve vurgulu eşleşmeyi gösterir; satır numarası dosyada o satıra gider | e2e S1 (yol, satırlar 3–5, vurgu aralığı, dil, yan filtre sayıları, yolunda terim geçen dosya önce); web bileşen testleri (kart, `<mark>`, satır bağlantısı `#L4`, satır işareti ve kaydırma); duman testi (sonuç, satır bağlantısı satırı işaretledi) |
| S2 | Kullanıcı yalnızca üyesi olduğu (genel) veya okuyabildiği (bu repoda) repoların sonucunu görür; ADMIN/AUDITOR genel aramada yalnızca üyeliklerini görür; göremediği repoda `404`; üyelikten çıkarılınca sonuçlar hemen kaybolur | e2e S2 (yabancı repo yok; `repo:` kapsamı genişletmiyor; ADMIN/AUDITOR genelde boş, repo içinde görüyor; işbirlikçi eklenip çıkarılınca sonuç hemen değişiyor; `404`); duman testi (DEVELOPER, ADMIN'in reposunu sonuçta görmüyor; arama ve dosya listesi `404`) |
| S3 | Silinen repo ve silinen projenin repoları hiçbir sonuçta yok; arşivli repo aranır | e2e S3 (arşivli aranıyor; silinen hemen yok; tarama satırlarını siliyor; silinen projenin reposu genel ve repo içi aramada yok) |
| S4 | Push, web commit ve merge sonrası içerik 1 dk içinde aranabilir; silinen dosya sonuçtan çıkar; zorla push doğru dizinlenir | e2e S4 (web commit, silme, ilişkisiz geçmişle zorla push, merge edilen PR, varsayılan dal değişikliği kuyruğa alıyor ve dizin yeni ağacı izliyor; özellik dalı push'u dizine dokunmuyor); duman testi (ikinci push birkaç saniyede aranabildi, eski içerik çıktı); staging ölçümünde dizin gönderimle aynı hızda |
| S5 | İkili, büyük, minify, `node_modules`, kilit ve `.env`/anahtar dosyaları dizine girmez; repo sınırı aşılınca kısmi dizin belirtilir | e2e S5; shared birim (`excludedByPath`); API birim (NUL, geçersiz UTF-8, uzun satır, BOM) |
| S6 | Tırnak, `-`, `*`, `%`, `_`, `\`, `;` ve SQL/komut benzeri terimler metin olarak aranır; ham SQL yok (lint), zaman sınırı aşımı `503` | e2e S6 (`100%`, `a_b`, `C:\temp\…`, `'; DROP TABLE users; --` metin olarak; kısa terim genelde `400`, repo içinde çalışıyor); gerçek PostgreSQL'de `statement_timeout` hatası tanınıyor (e2e); birim (zaman aşımı `503 search_timeout`); `pnpm lint` (`$queryRawUnsafe` yasak) |
| S7 | Niteleyiciler (`repo:`, `path:`, `ext:`, `lang:`, `case:yes`), sayfalama, 1000 sınırı ve yan filtre sayıları doğru | e2e S7 (her niteleyici; `case:yes`; 1006 satırda `1000+`, sayfa 2, sayfa 51 `400`, yan filtre 1001; yolunda terim geçen dosya ilk 1001'in dışında olsa da başta); web bileşen testleri (filtre bağlantıları niteleyiciyi ekleyip kaldırıyor, Aa) |
| S8 | Dosyaya git her dalda çalışır; `t` kısayolu açar | e2e S8 (dal, commit OID'i, olmayan ref `404`, `ref:yol` `404`, yabancı `404`); web bileşen testi (`t`, süzme, Enter, hata); duman testi |
| S9 | 100 repo / 1 GB sentetik kodda genel arama p95 < 2 sn (staging ölçümü) | §2: p95 972 ms, p50 147 ms, 320 istek |
| S10 | Duman testinde arama akışları; 0 CSP ihlali; aramalar audit'te ve günlükte yok, yeniden kurma audit'te var | duman testi geliştirmede 41/41, HTTPS staging'de 42/42; CSP ihlali 0; e2e S10 (arama terimleri audit'te yok, `code_search.rebuild_requested` kapsamla kayıtlı, AUDITOR okuyor ama yeniden kuramıyor) |

## 4. Duman testi notları

- Geliştirme yığını (`localhost:8080`) duman testinin kendi veritabanına (`tayyar_smoke`) bağlanarak koşturuldu. Faz 17 migration'ı bu veritabanına uygulanmamıştı; ilk denemede uygulandı.
- Faz 17 adımları:
  1. ADMIN kendi ad alanında bir repo açtı ve uydurma bir kelime içeren dosyayı git ile gönderdi.
  2. Dar ekranda `/` arama sayfasını repo kapsamıyla açtı.
  3. Masaüstü genişliğinde `/` kutuya odaklandı. Liste "bu repoda" ve "tüm repolar" seçeneklerini gösterdi.
  4. Sonuçta kelime vurgulandı. Dosyadaki `<img onerror>` metin olarak kaldı.
  5. Tüm repolarda yan filtreler göründü.
  6. Satır bağlantısı dosyayı açtı ve satırı işaretledi.
  7. İkinci push birkaç saniyede aranabildi; eski içerik sonuçtan çıktı.
  8. `t` ile dosya bulunup açıldı.
  9. Yönetici kartı göründü.
  10. DEVELOPER bu repoyu sonuçta görmedi; API `404` döndü.
- **Duman testinin bulduğu iki ürün hatası** (ikisi de düzeltildi ve testlerle sabitlendi):
  1. 768 pikselden dar ekranda kutu gizli olduğu için `/` görünmeyen bir alana odaklanıyordu. Artık arama sayfasını repo kapsamıyla açıyor; büyüteç bağlantısı da kapsamı koruyor.
  2. Next.js istemci tarafı gezintide adresi `pushState` ile değiştiriyor; CSS `:target` bunu görmüyor. Arama sonucundan gelen satır vurgulanmıyordu. Satır artık `location.hash`'ten işaretleniyor.
- **Faz 16'dan kalan bir hata da Faz 17 testlerinde bulundu:** tarayıcıdan yapılan ilk commit, boş repoyu "boş" olarak bırakıyordu (`is_empty`, `pushed_at` güncellenmiyordu). Bu yüzden boş repoya web'den eklenen ilk dosyada "Dosyaya git" `404` veriyordu. Düzeltildi ve `web-edit` e2e testine kontrol eklendi.
- **HTTPS staging:** ilk koşuda 42 adımın hepsi geçti, CSP ihlali 0. Ancak iki beklenmeyen konsol satırı vardı: çıkış sırasında `/login?next=…` için Next.js'in arka plan RSC isteği `net::ERR_FAILED` ile kesildi ve Next.js normal sayfa açılışına döndü. Sayfa geçişinin yarıda kestiği bir istek gibi görünüyor; ürün hatası değil. Tekrar koşuda 42/42, beklenmeyen hata 0.

**Tam e2e koşuları:** sayılar üçüncü koşudan.

1. **İlk koşu: 13 hata.**
   - 8'i kod araması testleriydi. Bütün e2e test uygulamaları aynı veritabanını paylaşıyor ama her birinin Git deposu ayrı. Kod araması açık olan başka bir uygulama, bu dosyanın repolarını dizinlemeye çalışınca diski bulamıyor ve repoyu "hatalı" işaretliyordu. Üretimde tek uygulama ve tek depo olduğu için bu durum yalnızca testlere özgü. Test uygulamalarında kod araması artık varsayılan olarak kapalı; kod araması dosyası kendisi açıyor.
   - 1'i gerçek bir eksikti: zamanlayıcı testi kayıtlı işleri listeliyor ve yeni `code-search-index` işini tanımıyordu. Kod araması açıkken bu işin kayıtlı olduğunu doğrulayan bir kontrol eklendi.
   - Kalan 4 (alerts zaman aşımı, access yarış testi) tek başına geçti. Faz 16'da da görülen yük kaynaklı zaman aşımları.
2. **İkinci koşu: 4 hata.**
   - S4 yük altında 5 sn test sınırını aştı. Yarıda kalan dizinleme repoları kiralı tuttuğu için S5 ve S10 bekleyip vazgeçti. Kod araması testlerinin sınırı 60 sn yapıldı. Dizinleme yardımcısı artık kiralı repo için kısa aralıklarla bekliyor.
   - 4. hata `ci-api`'deydi (aşağıdaki bilinen hata).
3. **Üçüncü koşu: 712/712.**

**Faz 12'den kalan, bu fazda bulunan bir hata (düzeltilmedi):** bir CI çalıştırmasının işleri `created_at` ile sıralanıyor. Bu değer `now()`, yani transaction başlangıcı; aynı çalıştırmanın bütün işlerinde aynı. Sıra bu yüzden veritabanının döndürdüğü sıraya kalıyor. İkinci e2e koşusunda `ci-api` testi `lint`'i `build`'den önce buldu; test tek başına geçiyor. Kalıcı çözüm işlere bir sıra kolonu eklemek (migration). Faz 17'nin kapsamı dışında olduğu için açık konulara yazıldı.

## 5. Bilinen sınırlar

- **Yalnızca varsayılan dal aranıyor.** Diğer dallar ve geçmiş aranmıyor; "Dosyaya git" her dalda çalışıyor.
- **Düz metin araması.** Düzenli ifade, sembol veya tanım araması yok. Her terim dosyanın herhangi bir yerinde geçmeli; satır yakınlığı aranmıyor.
- **Genel aramada her terim en az 3 karakter olmalı.** Trigram indeksi için gerekli; repo içinde kısa terim aranabiliyor.
- **Sonuç 1000'i aşınca sıra yaklaşık.** Sıralama, bulunan ilk 1001 eşleşme ile yolunda terim geçenler arasında yapılıyor (§2).
- **Dizin diskte yer tutuyor.** Gerçek kodda kod boyutunun 2–3 katı beklenmeli. Sistem sayfasındaki kart boyutu gösteriyor; `CODE_SEARCH_ENABLED=false` dizinlemeyi durduruyor.
- **ADMIN ve AUDITOR genel aramada yalnızca üyeliklerini görüyor** (ürün sahibi kararı). Diğer repolarda repo içinden arayabiliyorlar.
