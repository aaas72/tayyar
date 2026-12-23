# Geliştirme Yol Haritası

> **Durum:** Taslak v2 (mimari denetim sonrası, [ARCHITECTURE_REVIEW](../architecture/ARCHITECTURE_REVIEW.md)) · **Tarih:** 2026-12-03
> İlgili: [PHASE_1_IMPLEMENTATION_PLAN](PHASE_1_IMPLEMENTATION_PLAN.md) · [SYSTEM_ARCHITECTURE](../architecture/SYSTEM_ARCHITECTURE.md)

## 1. Çalışma kuralları

1. **Faz kapısı:** Her faz sonunda rapor hazırlanır (değişiklikler, dosyalar, test sonuçları, kalan işler). Onay gelmeden sonraki faza **geçilmez**.
2. **Önce doküman:** Bir fazın kodu, ilgili mimari dokümanlar okunmadan yazılmaz. Mimariyi değiştiren her karar [ADR](../decisions/ARCHITECTURE_DECISION_RECORDS.md) dosyasına işlenir.
3. **Definition of Done (her iş için):**
   - Kod derlenir, lint temizdir, unit testler yazılmış ve geçiyordur.
   - Değişen davranış e2e veya entegrasyon testiyle kapsanmıştır (gerçek PostgreSQL / gerçek `git`).
   - Yetki kontrolleri backend'dedir ve negatif testleri vardır (yetkisiz kullanıcı ne alıyor?).
   - Audit gerektiren eylemler audit log'a yazılır.
   - Doküman ve `.env.example` güncellenmiştir. Gizli bilgi commit'lenmemiştir.
   - Çalışan bir özellik bozulmamıştır (tüm test paketi yeşil).
4. **Eksik iş tamamlanmış gibi gösterilmez.** Kısmi teslimler raporda açıkça "eksik" olarak işaretlenir.

## 2. Faz bağımlılıkları

```mermaid
flowchart LR
    F1["Faz 1<br/>Altyapı"] --> F2["Faz 2<br/>Authentication"]
    F2 --> F3["Faz 3<br/>Authorization"]
    F3 --> F4["Faz 4<br/>Project ve Repository"]
    F4 --> F5["Faz 5<br/>Git Engine"]
    F5 --> F6["Faz 6<br/>Pull Request"]
    F6 --> F7["Faz 7<br/>Code Review ve<br/>Branch Protection"]
    F5 --> F8["Faz 8<br/>Release"]
    F7 --> F9["Faz 9<br/>Yönetim ve Güvenlik"]
    F8 --> F9
    F9 --> F10["Faz 10<br/>Production"]
```

> Faz 4'teki dosya tarayıcısı, Git okuma primitiflerine (`GitRunner`, `GitReader`) ihtiyaç duyar. Bu nedenle GitModule'ün **okuma kısmı** Faz 4'te, transport ve yazma kısmı Faz 5'te yapılır.

## 3. Fazlar

### Faz 1: Altyapı
- **Hedef:** Çalışan monorepo iskeleti, yerel ortam, test ve CI temeli, mimari dokümanlar.
- **Çıktılar:** pnpm workspace, Next.js, NestJS, PostgreSQL (Docker Compose: üretime benzer base + dev override), en az yetkili DB rolleri (`tayyar_app` / `tayyar_migrator`), Prisma, liveness/readiness health, `packages/shared`, `infrastructure/` (Nginx, Dockerfile), Docker ağ izolasyonu, env doğrulama (`*_FILE`), CI.
- **Çıkış kriteri:** [PHASE_1_IMPLEMENTATION_PLAN §5](PHASE_1_IMPLEMENTATION_PLAN.md#5-kabul-kriterleri).
- **Durum:** Tamamlandı (2026-12-03). C1–C13 doğrulandı, CI yeşil: [PHASE_1_REPORT](PHASE_1_REPORT.md). Faz 2 onay bekliyor.

### Faz 2: Authentication
- **Kapsam:**
  - Kullanıcı oluşturma: ilk admin CLI ile (HTTP üzerinden değil), sonrakiler admin tarafından; açık kayıt yok. Kullanıcıyla birlikte kişisel namespace oluşturulur.
  - Login/logout, Argon2id, sunucu tarafı session, CSRF, güvenilir proxy / istemci IP.
  - Parola değiştirme ve **yönetici başlatmalı** parola sıfırlama (e-posta yok, [ADR-031](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-031)).
  - MFA/TOTP, kurtarma kodları, yönetici tarafından MFA sıfırlama.
  - Kademeli gecikmeli auth rate limit.
  - Temel audit log (`tayyar_app` için INSERT-only).
  - PAT altyapısı (oluşturma/iptal; Git'te kullanım Faz 5'te).
  - Zamanlanmış iş altyapısı ([ADR-030](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-030)): session/token temizliği.
  - Minimal kullanıcı yönetimi API'si ve ekranı (oluşturma, askıya alma, sıfırlama). Faz 9 paneli bunu genişletir.
  - Faz 2–3 arasında yalnızca sistem rolü kontrolü (`ADMIN` guard) vardır; tam RBAC Faz 3'te gelir.
  - Partial index / drift kontrolü (`prisma migrate diff`) CI'a eklenir.
- **Çıkış kriteri:** Login → MFA → oturum akışı e2e testli. Brute-force limitleri test edilmiş. Parola değişiminde ve askıya almada tüm oturumlar ile PAT'ler düşüyor. Güvenlik header'ları ve CSP aktif. Audit log'a `tayyar_app` ile UPDATE/DELETE yapılamadığı testli.
- **Bağımlılık:** Q2 → yerel kullanıcılar ([ADR-036](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-036)).
- **Durum:** Tamamlandı ve ürün sahibince onaylandı (2026-12-03). Plan: [PHASE_2_IMPLEMENTATION_PLAN](PHASE_2_IMPLEMENTATION_PLAN.md), rapor: [PHASE_2_TEST_REPORT](PHASE_2_TEST_REPORT.md).

### Faz 3: Authorization
- **Kapsam:** Sistem rolleri (`ADMIN`, `AUDITOR`, `USER`), namespace sahipliği, proje ve repository (collaborator) rolleri, izin matrisi (kodda), `AccessPolicy`, `PermissionGuard`, yöneticilerin tüm repoları görmesi ve bunun audit'e yazılması, üyelik yönetimi API'leri.
- **Çıkış kriteri:** Rol × izin matrisinin tamamı unit testle doğrulanmış. IDOR negatif testleri mevcut. Eklenmemiş kullanıcının erişemediği ve yöneticinin erişebildiği testlerle kanıtlanmış. Yetki tek noktadan veriliyor.
- **Kapsam kararı ([ADR-038](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-038)):** `projects` ve `repositories` (yalnızca metadata) tabloları, proje oluşturma, proje üyeleri ve repo collaborator API'leri ile asgari proje ekranları Faz 3'tedir. Diskte repo oluşturma ve gözatma Faz 4'te kalır.
- **Durum:** Tamamlandı ve ürün sahibince onaylandı (2026-12-06). Plan: [PHASE_3_IMPLEMENTATION_PLAN](PHASE_3_IMPLEMENTATION_PLAN.md) · Rapor: [PHASE_3_TEST_REPORT](PHASE_3_TEST_REPORT.md).

### Faz 4: Project ve Repository
- **Kapsam:** Kişisel repo (her kullanıcı kendi namespace'inde) ve proje reposu oluşturma (bare init), collaborator ekranı (API Faz 3'te), proje ayarları ve silme (oluşturma ve üyeler Faz 3'te), listeleme (yalnızca erişilebilen repolar; tüm repolar private), sahiplik devri (admin), arşivleme/soft delete, `GitRunner` + `GitReader` (okuma), dosya tarayıcısı, README render (sanitize), ham dosya sunumu.
- **Çıkış kriteri:** Oluşturulan repo diskte UUID yolunda. Eklenmemiş kullanıcı repoyu listede ve URL'de göremiyor (404). `ADMIN`/`AUDITOR` tüm repoları görüyor ve bu erişim audit'e düşüyor. XSS payload setiyle README ve dosya görüntüleme testleri geçiyor.
- **Not:** Bu fazda push henüz yok (Faz 5). Dosya tarayıcısı testleri, test kodunun `git` CLI ile hazırladığı fixture repolarla yapılır. Global arama bu fazda yoktur (ertelendi), yalnızca erişilebilir repo listesinde filtreleme vardır.
- **Kararlar ([ADR-039](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-039)):** README ile isteğe bağlı başlatma; silinen repo 30 gün çöpte, yalnızca `ADMIN` geri yükler; devir `OWNER` (oluşturabildiği hedefe) ve `ADMIN` (gerekçeyle); arşiv izni `repository.archive`; Q3 açık, varsayılan limitler.
- **Durum:** Tamamlandı ve ürün sahibince onaylandı (2026-12-06). Plan: [PHASE_4_IMPLEMENTATION_PLAN](PHASE_4_IMPLEMENTATION_PLAN.md) · Rapor: [PHASE_4_TEST_REPORT](PHASE_4_TEST_REPORT.md).

### Faz 5: Git Engine
- **Kapsam:** Smart HTTP (clone/fetch/push, PAT, `/git/*` eşlemesi), iç API listener'ı (`:3101`) ve `gitint` ağı, `apps/git-ssh` (OpenSSH + forced command, kalıcı host key'ler, `api` ile ortak base image), SSH key yönetimi, hook altyapısı (pre/post-receive, write freeze ve disk eşiği kontrolü), branch listeleme/oluşturma/silme, commit geçmişi, diff, karşılaştırma.
- **Çıkış kriteri:** Gerçek `git` istemcisiyle HTTPS ve SSH üzerinden clone/push/fetch e2e testleri (protokol v2 dahil). Enjeksiyon test seti geçiyor. Yetkisiz push reddediliyor ve audit'e düşüyor. Askıya alınan kullanıcının key'i ve PAT'i anında reddediliyor. `:3101` portu Nginx'ten ve web container'ından erişilemiyor. Container yeniden oluşturulunca SSH host key değişmiyor.
- **Bağımlılık:** Q7 (SSH portu).
- **Durum:** Tamamlandı ve ürün sahibince onaylandı (2026-12-06). Plan: [PHASE_5_IMPLEMENTATION_PLAN](PHASE_5_IMPLEMENTATION_PLAN.md) · Kararlar: [ADR-040](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-040) · Rapor: [PHASE_5_TEST_REPORT](PHASE_5_TEST_REPORT.md).

### Faz 6: Pull Request
- **Kapsam:** PR oluşturma, branch karşılaştırma, reviewer atama, PR yorumları, merge (merge commit / squash) ve CAS, PR ref'leri (`refs/pull/N/head`), push ile PR güncelleme, **temel uygulama içi bildirimler** (reviewer atandı, PR'a yorum yapıldı, PR merge edildi). Reviewer ataması bildirim olmadan işlevsiz kalırdı; e-posta Faz 9'da gelir.
- **Ek kapsam (2026-12-06, ürün sahibi):** Arayüz tasarım sistemi ve mevcut ekranların ona taşınması, PR ekranlarından önce ([ADR-041](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-041)). PR ayrıntıları: [ADR-042](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-042).
- **Çıkış kriteri:** Eşzamanlı merge ve push senaryosu testli (CAS). Çakışma doğru raporlanıyor. Tüm ekranlar ortak tasarım bileşenlerini kullanıyor; açık ve koyu temada erişilebilirlik kontrolleri geçiyor.
- **Durum:** Tamamlandı ve ürün sahibince onaylandı (2026-12-06). Plan: [PHASE_6_IMPLEMENTATION_PLAN](PHASE_6_IMPLEMENTATION_PLAN.md) · Rapor: [PHASE_6_TEST_REPORT](PHASE_6_TEST_REPORT.md).

### Faz 7: Code Review ve Branch Protection
- **Kapsam:** Satır bazlı yorumlar, approve / request changes, eski onayların düşürülmesi, zorunlu reviewer ve onay sayısı, protected branch kuralları (UI + hook), onaysız merge engeli.
- **Çıkış kriteri:** Kuralları atlatma denemeleri (doğrudan push, force push, branch silme, onaysız merge) hem web hem Git üzerinden reddediliyor.
- **Durum:** Tamamlandı ve ürün sahibince onaylandı (2026-12-06). Plan: [PHASE_7_IMPLEMENTATION_PLAN](PHASE_7_IMPLEMENTATION_PLAN.md) · Kararlar: [ADR-043](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-043) · Rapor: [PHASE_7_TEST_REPORT](PHASE_7_TEST_REPORT.md).

### Faz 8: Release
- **Kapsam:** Annotated tag, SemVer doğrulama, release oluşturma/taslak/yayın, release notes (önceki tag'den bu yana commit ve PR listesi), arşiv indirme.
- **Çıkış kriteri:** Tag'ler protected branch kurallarından bağımsız olarak `release.manage` iznine tabi.
- **Durum:** Tamamlandı, ürün sahibi onayı bekliyor (2026-12-06). Plan: [PHASE_8_IMPLEMENTATION_PLAN](PHASE_8_IMPLEMENTATION_PLAN.md) · Kararlar: [ADR-044](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-044) · Rapor: [PHASE_8_TEST_REPORT](PHASE_8_TEST_REPORT.md).

### Faz 9: Yönetim ve Güvenlik
- **Kapsam:** Birleşik admin paneli (Faz 2–4'te gelen kullanıcı/devir API'leri üzerine; projeler, sistem durumu, disk doluluğu), audit log arayüzü + dışa aktarma + mühürleme işi (hash zinciri, WORM'a dışa aktarma), e-posta bildirimleri ve e-posta ile self-servis parola sıfırlama (SMTP: Q4), yedekleme (yazma dondurma, snapshot, şifreli kopya, uzlaştırma işi) ve geri yükleme testi, güvenlik testleri (ZAP, bağımlılık ve secret taraması).
- **Çıkış kriteri:** Geri yükleme testi ve uzlaştırma raporu başarıyla belgelenmiş. Audit zinciri doğrulama işi kurcalanmış kaydı tespit ediyor. Güvenlik test raporunda kritik ve yüksek bulgu yok.
- **Bağımlılık:** Q4 (SMTP), Q8 (RPO/RTO), sunucuda snapshot destekli dosya sistemi kararı (LVM/ZFS/btrfs).
- **Karar (2026-12-06):** SMTP ayarla bağlanır ([ADR-048](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-048)); yedek snapshot'sız, `git bundle` + `pg_dump` ile; Q8 hedefleri ertelendi ([ADR-050](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-050)); mühürleme veritabanı fonksiyonuyla ([ADR-049](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-049)). Plan: [PHASE_9_IMPLEMENTATION_PLAN](PHASE_9_IMPLEMENTATION_PLAN.md).

### Faz 10: Production
- **Kapsam:** Staging ve production compose/profilleri, TLS, sertleştirilmiş container'lar, secret dosyaları, monitoring (metrics, log toplama, alarmlar), yedek/DR runbook'ları, şirket sunucusuna kurulum, RPO/RTO doğrulaması.
- **Çıkış kriteri:** Staging'de tam regresyon. DR tatbikatı yapılmış. Operasyon runbook'ları `docs/` altında.
- **Karar (2026-12-07):** Sunucu henüz yok, önce yerel staging; sertifika dosyadan (Q5 açık); erişim yalnızca şirket ağı/VPN; yerleşik izleme ve e-posta alarmları ([ADR-056](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-056)). Plan: [PHASE_10_IMPLEMENTATION_PLAN](PHASE_10_IMPLEMENTATION_PLAN.md).

### Faz 11: Issue takibi (yol haritası sonrası, ürün sahibinin seçimi)
- **Kapsam:** Repo başına issue'lar: etiketler, atananlar, yorumlar, kapanış nedeni, zaman çizelgesi, bildirimler, filtreli liste, PR merge'iyle kapatma, `#N` bağlantıları.
- **Çıkış kriteri:** K1–K9 ([plan](PHASE_11_IMPLEMENTATION_PLAN.md)); duman testinde issue akışı, 0 CSP ihlali.
- **Karar (2026-12-08):** Faz 10'dan sonra kapsam dışı listesinden issue takibi seçildi ([ADR-058](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-058)); plan onaylandı.

### Faz 12: Dahili CI (ürün sahibinin seçimi)
- **Kapsam:** Repodaki `.tayyar/ci.yml` ile push ve PR'da yalıtılmış konteynerlerde lint/test/build; ayrı çalıştırıcı (runner), canlı log, CI secret'ları, commit durumları, PR'da kontroller, korumalı dalda zorunlu kontroller.
- **Çıkış kriteri:** L1–L9 ([plan](PHASE_12_IMPLEMENTATION_PLAN.md)); yalıtım testleri; duman testinde CI akışı, 0 CSP ihlali.
- **Karar (2026-12-08):** Önce webhook'lar seçildi ([ADR-059](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-059), ertelendi); şirkette CI aracı olmadığından dahili CI'a geçildi ([ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060)). Sonraki adaylar sırasıyla: push'ta secret taraması, repo şablonları, önizleme/yayın.

### Faz 13: Push'ta secret taraması (ürün sahibinin seçimi)
- **Kapsam:** pre-receive kararında yeni commit'lerin eklenen satırlarında secret araması (özel anahtarlar, bilinen token biçimleri, parolalı bağlantı adresleri, gizli adlı yüksek entropili değerler, `.env` dosyaları); bulguda push reddi, Türkçe ve maskeli açıklama; satır işareti `tayyar:allow-secret`; repo ayarında kapatma; audit.
- **Çıkış kriteri:** M1–M7 ([plan](PHASE_13_IMPLEMENTATION_PLAN.md)); e2e push reddi; secret değeri hiçbir kayıtta yok; duman testinde ret akışı, 0 CSP ihlali.
- **Karar (2026-12-12):** Faz 12 onayıyla başladı ([ADR-064](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-064)).

### Faz 14: Repo şablonları (ürün sahibinin seçimi)
- **Kapsam:** Repoyu şablon işaretleme (erişimi olanlar veya ADMIN onaylı kurumsal şablon), şablondan geçmişsiz yeni repo, şablon listesi, Node.js/Python `.gitignore` başlangıç dosyaları, audit, arayüz.
- **Çıkış kriteri:** N1–N8 ([plan](PHASE_14_IMPLEMENTATION_PLAN.md)); geçmişin taşınmadığı e2e ile doğrulanır; duman testinde şablon akışı, 0 CSP ihlali.
- **Karar (2026-12-12):** Faz 13 onayıyla başladı ([ADR-065](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-065)).

### Faz 15: Pages (ürün sahibinin seçimi, GitHub issue #1)
- **Kapsam:** Repodaki statik sitenin şirket içinde kendi adresinde yayını (dal klasörü veya dahili CI çıktısı), push'ta otomatik yayın, PR önizlemesi, geri alma, SPA ve `404.html`; ayrı ana bilgisayar adlarıyla yalıtım; görünürlük repo erişimi veya şirket geneli (giriş gerekli).
- **Çıkış kriteri:** O1–O10 ([plan](PHASE_15_IMPLEMENTATION_PLAN.md)); yalıtım ve yetki e2e ile, çerez/CSRF denemeleri staging'de gerçek tarayıcıyla; duman testinde yayın ve önizleme akışı, 0 CSP ihlali.
- **Karar (2026-12-13):** Faz 14 onayıyla başladı ([ADR-066](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-066)). Kalan GitHub eşdeğeri özellikler GitHub issue'larında (#2–#19), sıra takip issue'su #20'de.

### Faz 16: Tarayıcıdan dosya düzenleme ve yükleme (GitHub issue #2)
- **Kapsam:** Tarayıcıdan dosya oluşturma, düzenleme, yeniden adlandırma/taşıma, silme ve çoklu yükleme; her değişiklik kullanıcının commit'i; korumasız dala doğrudan, korumalı dalda yeni dal + pull request; push kuralları (yetki, dal koruması, secret taraması, sınırlar) uygulama içinde; eşzamanlı düzenleme koruması.
- **Çıkış kriteri:** P1–P10 ([plan](PHASE_16_IMPLEMENTATION_PLAN.md)); push'un ret durumları web ucuna karşı e2e ile; duman testinde düzenleme ve yükleme akışları, 0 CSP ihlali.
- **Karar (2026-12-13):** Faz 15 onayıyla sıradaki iş ([ADR-067](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-067)); plan onaylandı (2026-12-13). Faz 16 tamamlandı ve onaylandı (2026-12-13).

### Faz 17: Kod içinde arama (GitHub issue #3)
- **Kapsam:** Varsayılan dalda içerik araması (bu repoda ve kullanıcının tüm repolarında), niteleyiciler (`repo:`, `path:`, `ext:`, `lang:`, `case:yes`), satır ve vurguyla sonuç, sayfalama; repo içinde dosyaya git. Dizin PostgreSQL'de (`pg_trgm`), push sonrası arka planda güncellenir; ayrı servis yok.
- **Çıkış kriteri:** S1–S10 ([plan](PHASE_17_IMPLEMENTATION_PLAN.md)); yetki ve özel karakterler e2e ile; 100 repo / 1 GB sentetik kodda p95 < 2 sn staging ölçümü; duman testinde arama akışları, 0 CSP ihlali.
- **Karar (2026-12-13):** Faz 16 onayıyla #20'deki sıradaki iş ([ADR-068](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-068)); mimari, arama kutusu, sonuç sayfası ve yönetici kapsamı ürün sahibince seçildi; plan onaylandı (2026-12-13). Faz 17 tamamlandı ([test raporu](PHASE_17_TEST_REPORT.md)) ve onaylandı (2026-12-13).

### Faz 18: Blame görünümü (GitHub issue #4)
- **Kapsam:** Dosyanın her satırını son değiştiren commit, yazar ve tarih; aynı commit'ten gelen satırlar tek blokta, yaş şeridi, "bu commit'ten önceki hâli" bağlantısı; dosya görünümünde Kod | Blame seçici. Yeni git alt komutu `blame`; migration yok.
- **Çıkış kriteri:** B1–B8 ([plan](PHASE_18_IMPLEMENTATION_PLAN.md)); sonuç `git blame` ile birebir aynı (gerçek git ile birim test); yetki `404`; XSS testi; duman testinde blame akışı, 0 CSP ihlali.
- **Karar (2026-12-13):** Faz 17 onayıyla #20'deki sıradaki iş ([ADR-069](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-069)); blok düzeni ve geçiş ürün sahibince seçildi; plan onaylandı (2026-12-13); uygulandı ve onaylandı (2026-12-13: "Onaylıyorum, #5'e geç"; [PHASE_18_TEST_REPORT](PHASE_18_TEST_REPORT.md)).

### Faz 19: Bahsetme ve bildirimi (GitHub issue #5)
- **Kapsam:** Issue, PR ve yorumlarda `@kullanıcı`: o kişiye zil ve (ayara göre) e-posta bildirimi, metinde profil bağlantısı, yazarken imlecin altında öneri listesi; bahsedilen kişi katılımcı olur. Migration: `mentions` tablosu, iki bildirim türü, `users.email_mentions`.
- **Çıkış kriteri:** M1–M8 ([plan](PHASE_19_IMPLEMENTATION_PLAN.md)); okuyamayan kişiye bildirim yok ve sızıntı yok; 50 kişi sınırı; düzenlemede yalnızca yeni kişiye bildirim; XSS testi; duman testinde bahsetme akışı, 0 CSP ihlali.
- **Karar (2026-12-13):** Faz 18 onayıyla #20'deki sıradaki iş ([ADR-070](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-070)); öneri listesinin yeri, e-posta ayarı ve takip ürün sahibince seçildi; plan onaylandı (2026-12-13); uygulandı ve onaylandı (2026-12-13: "Onaylıyorum, #20'deki sıradakine geç"; [PHASE_19_TEST_REPORT](PHASE_19_TEST_REPORT.md)).

### Faz 20: PR'da kod önerisi (GitHub issue #7)
- **Kapsam:** Satır yorumunda ```` ```suggestion ```` bloğu (tek satır ya da en fazla 50 satırlık aralık); yorumda eski/yeni satırlar diff olarak; "Öneriyi uygula" ve toplu uygulama PR'ın kaynak dalına tek commit (dal koruması, secret taraması, CAS); yazar uygulayan, öneri yazarı `Co-authored-by`; satırlar değiştiyse "güncel değil"; uygulanınca thread çözülür. Migration: `review_comments` aralık ve uygulama kolonları, yeni PR olayı.
- **Çıkış kriteri:** K1–K9 ([plan](PHASE_20_IMPLEMENTATION_PLAN.md)); yalnızca kaynak dala yazabilen uygular; güncel olmayan öneri reddedilir; XSS testi; duman testinde öneri akışı, 0 CSP ihlali.
- **Karar (2026-12-13):** Faz 19 onayıyla #20'deki sıradaki iş ([ADR-072](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-072)); görünüm, satır aralığı ve uygulanınca thread'in çözülmesi ürün sahibince seçildi; plan onaylandı (2026-12-13).
- **Durum:** Tamamlandı, K1–K9 karşılandı ([PHASE_20_TEST_REPORT](PHASE_20_TEST_REPORT.md)); ürün sahibi onayladı (2026-12-14).

### Faz 21: CODEOWNERS (GitHub issue #8)
- **Kapsam:** Repodaki `CODEOWNERS` (hedef dalın sürümü) ile dosya sahipleri; PR açılınca ve yeni commit'te sahipler otomatik reviewer; dal korumasında "Kod sahibi onayı zorunlu" (her dosya için sahiplerinden biri); değişen dosyalarda sahip etiketi; `CODEOWNERS` görünümünde hata kutusu. Migration: koruma kuralı ve reviewer işareti, yeni PR olayı.
- **Çıkış kriteri:** T1–T9 ([plan](PHASE_21_IMPLEMENTATION_PLAN.md)); GitHub ile aynı desen sonuçları; PR kuralı gevşetemez; erişimsiz kullanıcı eklenmez; duman testinde kod sahibi akışı, 0 CSP ihlali.
- **Karar (2026-12-14):** Faz 20 onayıyla #20'deki sıradaki iş ([ADR-073](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-073)); onay kuralı, yazar tek sahipken davranış ve gösterim ürün sahibince seçildi; plan onaylandı (2026-12-14). Uygulandı, test raporu: [PHASE_21_TEST_REPORT](PHASE_21_TEST_REPORT.md); ürün sahibi onayladı (2026-12-14: "Onaylıyorum, #20'deki sıradakine geç").

### Faz 22: Bağımlılık güvenlik uyarıları (GitHub issue #18)
- **Kapsam:** npm ve Python lock dosyalarının varsayılan dalda taranması; OSV açık verisi yerel PostgreSQL'de (internet varsa günlük indirme, yoksa ADMIN dosya yüklemesi); repo "Güvenlik" sekmesi, gerekçeyle kapatma; yüksek/kritik açıkta BAKIMCI+ bildirimi; yönetim panelinde veri durumu ve repo özeti. Paket listeleri dışarı gönderilmez.
- **Çıkış kriteri:** V1–V10 ([plan](PHASE_22_IMPLEMENTATION_PLAN.md)); açıklı sürüm uyarı, düzeltilmiş sürüm uyarı üretmez; internetsiz yükleme; bozuk/kötü niyetli dosya ve arşiv çökertmez; duman testinde akış, 0 CSP ihlali.
- **Karar (2026-12-14):** Faz 21 onayıyla #20'deki sıradaki iş ([ADR-074](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-074)); Q9 için iki yol birden, ayrı Güvenlik sekmesi ve yüksek/kritikte BAKIMCI+ bildirimi ürün sahibince seçildi. Plan onaylandı (2026-12-14). Uygulandı, test raporu: [PHASE_22_TEST_REPORT](PHASE_22_TEST_REPORT.md); ürün sahibi onayladı (2026-12-14: "tamam başla onay veriyorum").

## 4. Geliştirme akışı (bu projenin kendi reposu için)

- **Branch modeli:** Trunk-based. `main` korumalıdır. İşler `feat/…`, `fix/…`, `docs/…` branch'lerinde yapılır ve PR ile birleştirilir.
- **Commit mesajları:** Conventional Commits (`feat(auth): …`, `fix(git): …`, `docs(adr): …`).
- **CI (Faz 1'de kurulacak):** install (frozen lockfile) → lint → typecheck → unit → e2e (PostgreSQL service ile) → build. Bunlara secret taraması da eklenir.
- **Sürümleme:** Faz sonları `v0.<faz>.0` olarak etiketlenir (ör. Faz 2 sonu `v0.2.0`).

## 5. Riskler

| Risk | Etki | Önlem |
|---|---|---|
| Git transport karmaşıklığı (stream, protokol v2, büyük push) | Faz 5 gecikmesi | Erken prototip ve gerçek istemciyle test. `http-backend` B planı (ADR-012). |
| Güvenlik kontrollerinin parçalı uygulanması | Yetki açığı | Tek `AccessPolicy`, negatif testlerin zorunlu olması (DoD) |
| Çerçeve sürümlerinin çok yeni olması (Next 16, Nest 12, Prisma 7) | Dokümantasyon ve uyumluluk sorunları | Sürümler sabitlenir, kontrollü yükseltme yapılır, gömülü dokümanlar okunur |
| Kapsam genişlemesi (issue, wiki, CI) | Takvim | Kapsam dışı listesi. Yeni kapsam ancak ADR ve onay ile eklenir. |
