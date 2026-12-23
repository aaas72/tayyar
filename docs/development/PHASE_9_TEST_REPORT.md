# Faz 9 Test Raporu: Yönetim, Audit, E-posta, Yedek

> **Tarih:** 2026-12-07 · **Kapsam:** P9-01 – P9-13 ([plan](PHASE_9_IMPLEMENTATION_PLAN.md), [ADR-048](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-048) – [ADR-055](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-055)) · **Durum:** Ürün sahibi onayladı (2026-12-07).

## 1. Özet

Faz 9 kapsamının tamamı uygulandı ve test edildi. Faz sırasında ürün sahibinin geri bildirimiyle bir arayüz turu da yapıldı (§6).

- **Audit mühürleme (ADR-049):** Hash zinciri veritabanında `audit_seal()` ile hesaplanıyor; `tayyar_app` ve şema sahibi mühür kolonlarına dokunamıyor. Kurcalanan, silinen ve sonradan gelen kayıtlar, yeniden hesaplanmış zincir (çapa dosyasıyla) yakalanıyor.
- **Audit arayüzü:** Filtreler, yerinde ayrıntı, CSV/NDJSON dışa aktarma (formül kaçışı, en çok 100 000 satır, dışa aktarma da audit'e yazılıyor), zincir durumu ve "Şimdi doğrula".
- **Yönetim paneli:** Genel bakış kartları (Git depolama, yedek, uzlaştırma, audit zinciri, e-posta, geri yükleme), projeler, bakım geçmişi; AUDITOR yalnızca okuyor, diğer roller `403`.
- **E-posta (ADR-048):** SMTP ayarla açılıyor; outbox, yeniden deneme, gönderilince gövde silme, düz metin. SMTP parolası yalnızca dosyadan okunuyor, yanıtlarda ve günlüklerde yok.
- **Self-servis parola sıfırlama:** Hesabın varlığını belli etmeyen yanıt; 30 dakika, tek kullanım, limitler, oturum iptali. E-posta kapalıyken uç yok.
- **Davet e-postayla (ADR-053):** Aktivasyon ve yönetici sıfırlama bağlantıları kullanıcının e-postasına gidiyor; e-posta kapalıysa bağlantı yöneticiye bir kez gösteriliyor.
- **Bildirim e-postaları:** Kullanıcının tercihine uyuyor, askıdaki kullanıcıya gitmiyor, içerikte yorum metni yok.
- **Yedek, geri yükleme, uzlaştırma (ADR-050):**
  - Yedek şifreli, imzalı ve tutarlı. Yazma dondurması sırasında yazmalar `503` alıyor; hata olsa da dondurma kalkıyor.
  - Geri yükleme yalnızca boş hedefe yapılıyor; ardından `fsck` ve uzlaştırma çalışıyor.
  - Uzlaştırma raporluyor; `--apply` yalnızca güvenli onarımları yapıyor.
  - **Çıkış kriteri I8 karşılandı:** yedekten yeni ortama geri yükleme hem e2e'de hem gerçek Docker imajlarıyla denendi (§5).
- **Güvenlik testleri:**
  - ZAP: kritik ve yüksek bulgu yok ([rapor](../security/ZAP_REPORT_PHASE_9.md)).
  - `pnpm audit --audit-level high` temiz. **Çıkış kriteri I10 karşılandı.**
- **Yaygın parola listesi (ADR-051):** 72 988 parola, çevrimdışı ve tekrarlanabilir biçimde üretiliyor.
- **MFA'yı geliştirmede kapatma (ADR-052):** `MFA_ENFORCE=false` yalnızca üretim dışında kabul ediliyor; Docker yığınında API bu ayarla açılmadı (§5).

Migration'lar: `20261206220000_phase9_audit_seal`, `20261206230000_phase9_audit_seal_horizon`, `20261207100000_phase9_email` (`pnpm db:drift`: "No difference detected"). Yeni npm bağımlılığı: `nodemailer` (ADR-048 §2, gerekçesiyle).

| Paket | Test | Sonuç |
|---|---|---|
| `scripts` (yasak API denetleyicisi) | 6 | ✅ 6/6 |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `packages/shared` (Faz 9: +4) | 187 | ✅ 187/187 |
| `apps/api` unit (Faz 9: +53) | 434 | ✅ 434/434 |
| `apps/api` e2e (gerçek PostgreSQL `tayyar_test`, `tayyar_app`, gerçek `git`, `pg_dump`/`pg_restore`, test SMTP sunucusu; Faz 9: +70) | 561 | ✅ 561/561 (45 dosya, iki kez üst üste) |
| `apps/web` (Faz 9: +94) | 322 | ✅ 322/322 |
| Tarayıcı duman testi (`apps/web/scripts/ui-smoke.mjs`, Chrome, production build, Mailpit) | 28 adım | ✅ (bkz. §4) |
| Docker yığını (gerçek imajlar, nginx; yedek → geri yükleme → uzlaştırma) | 14 kontrol | ✅ (bkz. §5) |
| OWASP ZAP (Docker yığını) | 4 tarama | ✅ kritik/yüksek 0 |

`pnpm lint` (yasak API kontrolü dahil), `pnpm typecheck`, `pnpm db:drift` ve `pnpm build` temiz.

```bash
pnpm db:up && pnpm db:migrate
pnpm lint && pnpm test && pnpm test:e2e && pnpm build
```

## 2. Tamamlanma kriterleri (I1–I12) ve testler

| # | Kriter | Kanıt | Sonuç |
|---|---|---|---|
| I1 | Yönetim paneli | e2e `admin-system` (6): ADMIN ve AUDITOR okuyor, USER `403`, anonim `401`; sayılar veritabanıyla birebir (§7.3); disk eşikleri, yazma dondurma ve `storage_full`, SMTP özeti (kimlik bilgisi yok), son çalışmalar, proje araması ve sayfalama. `restore` e2e: uzlaştırma API'si ADMIN `202`, aynı anda ikincisi `409`, yalnızca rapor; çalışmaları ADMIN ve AUDITOR okur, diğerleri `403`. `security-phase9` e2e: yönetim uçları PAT'i (`api:write` olsa da) reddediyor; proje listesindeki kullanıcı metni HTML değil JSON. Bileşen: özet 6, projeler 3, bakım 5; yönetim rotası kapsama testi (20, mutasyonla doğrulandı). Duman testi: kartlar, sol menüde yönetim sayfaları, USER `/admin/users`'tan ana sayfaya yönleniyor | ✅ |
| I2 | Audit arayüzü | e2e `audit-chain` (11; 4'ü bu kriter için): filtreler (eylem öneki, aktör, tarih, repo adı), kayıtta mühür bilgisi; CSV'de formül hücresi (`=HYPERLINK(…)`) başına `'` konarak etkisizleştiriliyor, NDJSON değeri olduğu gibi veriyor, iki dışa aktarma da audit'e yazılıyor; ADMIN ve AUDITOR dışında liste, zincir, doğrulama ve dışa aktarma `403`. Bileşen (11): metadata düz metin (XSS yükü metin olarak), filtre → liste ve dışa aktarma bağlantısı, doğrulama sonuçları. Duman testi: filtre, ayrıntı, CSV indirme (`text/csv`, `attachment`), `audit.exported`'ın listede görünmesi, "Şimdi doğrula" | ✅ |
| I3 | Mühürleme | e2e `audit-chain` (7'si bu kriter için): hash belgelenen tanımla bağımsız hesaplanıyor; `tayyar_app` ve şema sahibinin mühür dışı değişikliği trigger tarafından reddediliyor; geri alınan transaction'da değiştirilen ve silinen kayıt, mühürlüler arasında mühürsüz kalan (geç) kayıt, çapa uyuşmazlığı ve eksik satır yakalanıyor | ✅ |
| I4 | E-posta | Unit (11): başlık enjeksiyonu, şablonlar, yeniden deneme takvimi, hata kodu, ayar kuralları (TLS'siz parola reddi, üretimde `none` yalnızca localhost). e2e `email` (9): test SMTP sunucusuna gerçek gönderim, şifreli token, `4xx` sonrası yeniden deneme, 5 denemede `FAILED`, `5xx` hemen `FAILED`, gövdenin silinmesi (veritabanı kısıtı), askıdaki hesap, e-posta kapalıyken `409`, temizlik. `account-link-email` (4): davet ve yönetici sıfırlaması e-postayla, bağlantı yanıtta yok. Duman testi: davet ve sıfırlama Mailpit'e gerçekten gitti, yalnızca düz metin | ✅ |
| I5 | Self-servis sıfırlama | e2e `forgot-password` (7): var olan ve olmayan hesaba aynı yanıt ve aynı süre (≥ 400 ms), bağlantıyla tek kullanımlık sıfırlama, tüm oturumların kapanması, 31. dakikada ret, hesap (15 dk'da 1, günde 5) ve IP (dakikada 5) limitleri, askıdaki ve etkinleştirilmemiş hesap, Origin; e-posta kapalıyken `404`. Bileşen 5. Duman testi: bilinmeyen hesapta da aynı mesaj; e-postadaki bağlantıyla yeni parola, token adres çubuğundan siliniyor, eski parola reddediliyor | ✅ |
| I6 | Bildirim e-postaları | e2e `notification-email` (4): tercih kapalıyken yok, inceleme isteği e-postası, eylemi yapana gitmiyor, yorum metni e-postada yok, e-posta kapalıyken yalnızca uygulama içi. Unit 2, bileşen 2 | ✅ |
| I7 | Yedek | Unit (11): parça takası/atma/çevirme/kesme, yanlış anahtar ve etiket, manifest imzası; hata mesajlarında değer yok. e2e `backup` (4): dondurma sırasında web yazması `503`, şifresi çözülen döküm `PGDMP`, bundle'da `main`, düz dosya kalmıyor; `pg_dump` hatasında dondurma kalkıyor ve yarım dizin siliniyor; var olan dondurmada başlamıyor; saklama süresi. Docker: gerçek imajda 5 repo, dondurma 5,1 sn | ✅ |
| I8 | Geri yükleme testi (çıkış kriteri) | e2e `restore` (4, CI'da da çalışıyor): yeni veritabanı ve storage'a geri yükleme sonrası PR/kullanıcı satırları, audit sırası, ref'ler birebir; `tayyar_app` yetkileri ve hook yolu; değiştirilmiş manifest/bundle ve yanlış anahtar hedefe dokunmadan reddediliyor. Docker (§5): gerçek imajlarla yedek → boş veritabanı ve volume'e geri yükleme → `fsck` temiz, 5 reponun ref'leri birebir, sayılar ve ilk 72 audit kaydı aynı; geri yüklenen kurulumda giriş, MFA, PAT ve nginx üzerinden `git clone` | ✅ |
| I9 | Uzlaştırma | e2e `restore`: her bulgu türü (diskte olmayan repo, sahipsiz dizin, objesi olmayan PR head'i, tag'i olmayan sürüm, bitmemiş push), raporun hiçbir şeyi değiştirmemesi, `--apply` ile onarım, 1 saatlik yaş eşiği. Docker: kimlik adlı sahipsiz dizin raporlandı ve `--apply` ile `trash/`'e taşındı; adı kimlik olmayan dizin yalnızca raporlandı | ✅ |
| I10 | Güvenlik testleri (çıkış kriteri) | ZAP: kimliksiz ve oturumlu tam tarama, 91 uçlu derin aktif tarama, doğrulama taraması: kritik/yüksek 0; orta bulgular düzeltildi ve yeniden taramayla doğrulandı ([rapor](../security/ZAP_REPORT_PHASE_9.md)). CI'da `pnpm audit --audit-level high` temiz. `security-phase9` e2e (4: Origin, yönetim uçlarında PAT reddi, API CSP'si, JSON'da kullanıcı metni), kimlik formları bileşen testleri (6) | ✅ |
| I11 | Web | Duman testi: 28 adımda **0 CSP ihlali, 0 beklenmeyen konsol hatası**; enjekte edilen satır içi olay işleyicisi CSP ile engelleniyor; web depolamasında token yok (MFA önerisi tercihi yalnızca "Gizle"ye basınca yazılıyor). Kullanıcı içeriği (audit metadata, README, PR, sürüm başlığı, etiket mesajı) yalnızca metin | ✅ |
| I12 | Mevcut testler | Faz 1–8 testleri geçiyor; yeni rotalar route kapsama testinde; CI yeşil (son commit'ler) | ✅ |

## 3. Mutasyon (bozma) denemeleri

Testlerin gerçekten bir şeyi yakaladığını görmek için kod bilerek bozuldu; test kırıldı, kod geri alındı. İş kalemlerinin ayrıntısı [PROJECT_STATUS](../PROJECT_STATUS.md)'ta.

| İş | Deneme | Yakalayan |
|---|---|---|
| P9-02 mühürleme | 2 deneme | `audit-chain` e2e |
| P9-05 e-posta | 2 deneme | `email` e2e |
| P9-06 sıfırlama | 2 deneme | `forgot-password` e2e |
| P9-07 bildirim e-postası | 1 deneme | `notification-email` e2e |
| P9-08 yedek | `finally` içindeki dondurma kaldırma silindi | `backup` e2e |
| P9-09 uzlaştırma | 1 saatlik yaş eşiği ve tek seferde bir çalıştırma kontrolü kaldırıldı | `restore` e2e |
| P9-11 güvenlik | Bir yönetim rotası rol listesinden çıkarıldı | route kapsama unit |
| Arayüz turu | Giriş sayfasındaki fazla "Giriş" bağlantısı geri getirildi | kabuk bileşen testi |
| Duman testi bulgusu | `SidePanel` eski hâline döndürüldü (odak "Kapat"ta) | `side-panel` bileşen testi (§4) |
| Rapor hazırlığı | Genel bakışta aktif repo sayısı silinmişleri de saydı | `admin-system` e2e (§7.3) |
| Rapor hazırlığı | İki advisory lock anahtarı çakıştırıldı; migration'daki anahtar kayıttan çıkarıldı | `advisory-locks` unit (§7.4) |

## 4. Tarayıcı duman testi (P9-13)

`apps/web/scripts/ui-smoke.mjs`, Chrome (headless), production build (`next start`), gerçek nonce CSP. Testin kendi ortamı vardı: ayrı veritabanı `tayyar_smoke`, ayrı Git storage, API `:3021` (SMTP → Mailpit, `MFA_ENFORCE=true`), web `:3020`. Geliştirme veritabanına ve sunucularına dokunulmadı. Faz 2–8 adımları yeni arayüze (sol menü, yeni terimler, Kullanıcılar ekranı) göre güncellendi. Faz 9 için eklenenler:

1. **Kullanıcılar:** Liste ve durum filtreleri görünüyor; oluşturma formu kapalı. "Yeni kullanıcı" sağ paneli modal iletişim kutusu olarak açıyor ve odak paneldeki ilk alana geliyor. Davet **e-postayla** gidiyor:
   - Mailpit'teki e-posta yalnızca düz metin.
   - Bağlantının token'ı yöneticinin ekranında yok.
   - Arama yeni kullanıcıya daralıyor; durum "Davet bekliyor"; "Davet bekliyor" filtresi çalışıyor.
2. **Yönetim:** Genel bakışta sayılar ve beş kart var, e-posta "açık"; yönetim sayfaları sol menüde. Audit:
   - Eylem grubu ve aktörle filtre (`user.`, yönetici); ayrıntı açılıyor.
   - CSV dışa aktarma: `200`, `text/csv`, `attachment`, filtreli.
   - `audit.exported` listede görünüyor; "Şimdi doğrula" sonuç veriyor.
3. **Parolamı unuttum:**
   - Girişteki bağlantı forma götürüyor; var olan ve olmayan hesap için aynı mesaj çıkıyor.
   - E-postadaki bağlantı açılınca token adres çubuğundan siliniyor ve yeni parola belirleniyor.
   - Eski parola reddediliyor; kullanıcı yeni parolayla giriş yapıyor.

**Sonuç:** 28 adımın hepsi geçti; **0 CSP ihlali, 0 beklenmeyen konsol hatası**. `UI_SMOKE_SHOTS` ile Kullanıcılar, yeni kullanıcı paneli, genel bakış ve audit ekranlarının açık ve koyu temada görüntüleri alındı ve gözle kontrol edildi.

Duman testi iki sorun buldu, ikisi de düzeltildi:

- **`SidePanel` odağı yanlış yere koyuyordu (ürün hatası).** Odak ilk alan yerine başlıktaki "Kapat" düğmesine gidiyordu. Ayrıca etki her yeniden çizimde tekrar çalıştığı için yazarken odak kayabilirdi. Düzeltme: odak içerikteki ilk alana gidiyor ve yalnızca açılışta ayarlanıyor. Yeni bileşen testi (2) eski kodda kırılıyor.
- **Test betiğinde yarış.** Temiz veritabanında yeni kullanıcı arama sonucu gelmeden listede göründüğü için kontrol erken çalışıyordu. Kontrol artık listenin daralmasını bekliyor.

Ekran görüntülerinde ayrıca bir görsel hata bulundu ve düzeltildi: "Zincir sağlam" mesajında iki onay simgesi vardı.

Çalıştırmalar ve temizlik: dört çalıştırma yapıldı; ilk üçü yukarıdaki iki sorunda durdu, düzeltmelerden sonra dördüncüsü baştan sona geçti. Testin veritabanı her çalıştırmada silinip yeniden kuruldu ve sonunda silindi. Test API'si ve web süreçleri PID ile durduruldu.

## 5. Docker yığını (P9-13)

`docker compose --profile full`, imajlar yeniden derlendi. Yığın geçici bir override ile ayrı bir veritabanına (`tayyar_smoke`) ve ayrı bir Git volume'üne yönlendirildi; geliştirme verisine dokunulmadı. Bakım komutları API imajında `docker compose run` ile çalıştı. Yedek dizini, anahtar ve şema sahibinin bağlantısı salt okunur secret dosyası olarak bağlandı ([runbook](../operations/RUNBOOK.md)).

| Kontrol | Sonuç |
|---|---|
| Üretim modunda `MFA_ENFORCE=false` ile API açılmıyor: "MFA_ENFORCE: cannot be false in production (ADR-052)" | ✅ (beklenen ret) |
| Demo verisi nginx üzerinden yüklendi (API geliştirme modunda): 7 kullanıcı, 3 proje, 5 repo, gerçek `git push` ile commit'ler, 3 PR, inceleme ve merge, 2 sürüm | ✅ |
| API üretim moduna alındı (`NODE_ENV=production`, `MFA_ENFORCE=true`) | ✅ |
| Yedek (gerçek imaj, `postgresql18-client`): dondurma 5,1 sn, döküm 124 277 bayt, 5 bundle, şifreli, imzalı manifest | ✅ |
| Boş veritabanı ve boş volume'e geri yükleme: manifest ve 5 bundle doğrulandı, 5 repo, `fsck` hatası 0, uzlaştırma temiz | ✅ |
| Kaynak ve hedef: kullanıcı, repo, PR, inceleme, sürüm, üye sayıları aynı; audit 1–72 birebir (sıra ve eylem özeti); hedefte yalnızca `maintenance.restore` ve `maintenance.reconcile` (SYSTEM) eklendi | ✅ |
| 5 reponun ref'leri birebir (ad + obje), her birinde `git fsck` temiz | ✅ |
| Aynı yedeği dolu hedefe geri yükleme: "REFUSED: the target database is not empty", çıkış 1, hedef değişmedi | ✅ |
| Yığın geri yüklenen veritabanı ve volume'le üretim modunda açıldı; `/api/health/ready` `200` | ✅ |
| Geri yüklenen yönetici parolası çalışıyor; üretim MFA istiyor (`MFA_ENROLLMENT`), TOTP kuruldu, oturum `ACTIVE` | ✅ |
| Geri yüklenen PR'lar API'den geliyor; PAT oluşturuldu; nginx üzerinden `git clone`: 8 commit, `main` ve iki özellik dalı | ✅ |
| Uzlaştırma: adı kimlik olmayan dizin yalnızca raporlandı (`--apply` dahil) | ✅ |
| Kimlik adlı, 1 saatten eski sahipsiz repo: rapor "can_move_to_trash", `--apply` "moved_to_trash"; dizin `trash/`'te, sonraki raporda inceleme için görünüyor (hiçbir şey silinmez) | ✅ |
| Yığın geliştirme yapılandırmasına döndü (`tayyar`, `git_storage`); geçici veritabanları, volume'ler ve secret dosyaları silindi | ✅ |

**E-posta yığında test edilmedi.** `api` servisinde SMTP ayarı ve SMTP'ye çıkış ağı yok (ADR-048 §8: şirket relay'i ve `egress-smtp` ağı Faz 10'da). Üretimde API, localhost dışındaki bir SMTP sunucusuna şifresiz (`none`) bağlanmayı reddediyor. E-posta akışları gerçek Mailpit'le duman testinde (§4) ve test SMTP sunucusuyla e2e'de doğrulandı.

## 6. Ürün sahibi geri bildirimi ve arayüz turu (2026-12-07)

Ürün sahibi kullanıcı oluşturmayı ve genel görünümü kullanışsız buldu. 22 ekranın turundan sonra seçenekler görsel maketlerle soruldu ve önerilenler seçildi.

- **ADR-053:** Davet ve yönetici sıfırlama bağlantıları e-postayla gidiyor.
- **ADR-054:** e2e testleri ayrı veritabanında çalışıyor. Geliştirme veritabanı bir kez sıfırlandı (testlerden kalan 17 474 kullanıcı, 1 831 proje silindi) ve uydurma demo verisi yüklendi (`pnpm db:seed:demo`). Yönetim ekranlarındaki "başarısız" ve "sorun bulundu" uyarıları bu test kalıntılarından geliyordu.
- **ADR-055:**
  - İkinci düzey menü sol menüye taşındı; Repolar ve Projeler tablo oldu.
  - Kullanıcılar ekranı yenilendi: filtreler ve sayıları, "⋯" menüsü, sağ panel.
  - Türkçe terimler: Dallar, Sürümler, Etiketler, İnceleyenler, Ek erişimler, SSH anahtarları, Klonla. "Pull request" ve "commit" aynı kaldı.
  - Küçük düzeltmeler: Türkçe yedek hataları, "Sistem çalışıyor", gizlenebilir MFA önerisi, `/dashboard` yönlendirmesi, okunur görev kutuları.

Testleri: kabuk 4, Kullanıcılar 10, ana sayfa 2, `SidePanel` 2, proje ve repo listeleri; e2e: kullanıcı filtresi ve sayılar, proje sayıları, `pushedAt`.

## 7. Rapor hazırlanırken bulunan ve düzeltilenler

1. **`SidePanel` odağı** (§4).
2. **Audit doğrulama mesajında çift simge** (§4).
3. **Kararsız e2e testi.** `admin-system` › "counts follow the data", tam koşuda bir kez düştü: aktif repo 262 geldi, test ≥ 263 bekliyordu. Neden ürün hatası değil, testin varsayımıydı. Test "önceki değer + 1"i alt sınır sayıyordu; oysa paralel çalışan dosyalar aynı veritabanında repo siliyor. Test artık API değerini o anki veritabanı sayımıyla birebir karşılaştırıyor: API isteğinden önce ve sonra sayılıyor, iki sayım aynıysa API'nin değeri de aynı olmalı. Bu, eskisinden daha sıkı bir kontrol: aktif repo sayısına silinmişleri katan bozuk kod artık yakalanıyor (§3).
4. **Advisory lock anahtarı çakışmaları:**
   - `admin:create` komutu, `audit_seal()`'ın kilidiyle (7 302 001) aynı anahtarı kullanıyordu. Komut mühürlemeyi gereksiz yere bekliyordu.
   - Çöp kutusu temizleme işi, bildirim temizliğiyle (7 301 004) aynı anahtarı kullanıyordu. İkisi de "kilit alınamazsa bu turu atla" kullandığından biri arada sessizce atlanabiliyordu.
   - Düzeltme: tüm anahtarlar `src/core/locks/advisory-locks.ts`'te tek yerde. Yeni unit testi anahtarların benzersiz olduğunu, migration'lardaki anahtarların kayıtta bulunduğunu ve kaynakta kayıt dışı sabit anahtar olmadığını denetliyor; iki bozma denemesini yakaladı (§3). Uygulanmış migration'lar değişmedi.
5. **Belgede eksik:** kod `docs/operations` runbook'una referans veriyordu ama dosya yoktu. [`docs/operations/RUNBOOK.md`](../operations/RUNBOOK.md) yazıldı. README'ye e-posta, yedek ve Mailpit komutları ile runbook bağlantısı eklendi.

## 8. Bilinen sınırlar

1. **Docker yığınında e-posta yok.** SMTP relay'i ve çıkış ağı Faz 10'da (ADR-048 §8). Yığında e-posta kapalı; davet bağlantısı yöneticiye gösteriliyor.
2. **RPO/RTO hedefi yok** (ADR-050 §1, ürün sahibinin kararı). Yedek zamanlaması sunucuda kurulacak (runbook'ta systemd örneği). Uzak ve değiştirilemez kopya Faz 10'un ve sunucu yedeğinin işi.
3. **Dondurma süresi repo sayısıyla büyür.** Dosya sistemi snapshot'ı yok (sunucunun dosya sistemi bilinmiyor). Yedek sırasında push'lar ve web yazmaları kısa süre `503` alıyor.
4. **Yedek alma audit kaydına yazılmıyor.** Yalnızca `maintenance_runs`'ta ve yönetim panelinde görünüyor; geri yükleme ve uzlaştırma audit'e yazılıyor.
5. **Audit çapa dosyası varsayılan olarak ayarlı değil.** Panel bunu uyarıyor. Değiştirilemez çapa hedefi Faz 10'da.
6. **ZAP aktif taraması süreyle sınırlı.** Hız sınırının altında kalmak için tarama 60 dakikada kesildi; her kural her uca tam uygulanmamış olabilir ([rapor](../security/ZAP_REPORT_PHASE_9.md)).
7. **Sahipsiz dizinler elle silinir.** Uzlaştırma hiçbir şey silmez; `--apply` sonrası `trash/`'teki dizin raporda kalır, operatör inceleyip siler.
8. **Tarayıcı duman testi ve Docker yığını kontrolü CI'da çalışmıyor** (Chrome, Mailpit ve çalışan yığın gerekir); elle çalıştırıldı.
9. **Demo verisi MFA'sız bir yönetici ister.** Bu yüzden yalnızca geliştirme modunda çalışır (`MFA_ENFORCE=false`); üretimde reddedilir.

## 9. CI

GitHub Actions `CI` iş akışı her commit'te çalışıyor:

- lint, typecheck, unit
- e2e: PostgreSQL servisi, `<db>_test` veritabanı, gerçek `git`, `pg_dump`/`pg_restore`; geri yükleme testi dahil
- migration drift, build, `pnpm audit --audit-level high`
- Docker imajları ve imaj kontrolleri, gerçek `sshd` duman testi, gitleaks
