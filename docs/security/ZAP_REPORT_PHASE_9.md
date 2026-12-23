# Faz 9 Güvenlik Taraması: OWASP ZAP (P9-11)

**Tarih:** 2026-12-07 · **Araç:** OWASP ZAP `ghcr.io/zaproxy/zaproxy:stable` (Docker) · **Hedef:** yerel Docker yığını (`docker compose --profile full`, Nginx `127.0.0.1:8080`, `NODE_ENV=production`), commit `8d2dc81` üzerine bu rapordaki düzeltmeler.

**Sonuç:** Kritik ve yüksek risk bulgusu **yok** (çıkış kriteri I10). Orta riskli bulguların hepsi düzeltildi ve yeniden taramayla doğrulandı. Kalan düşük ve bilgi düzeyindeki bulgular aşağıda gerekçesiyle kabul edildi.

## 1. Kapsam ve yöntem

| Tarama | Kimlik | Kapsam | Sonuç |
|---|---|---|---|
| Tam tarama (`zap-full-scan.py`) | yok | `/` örümcek (3 dk) + aktif tarama (en çok 15 dk) | FAIL 0 · WARN 2 · PASS 141 |
| Tam tarama (`zap-full-scan.py`) | `PROJECT_MANAGER` oturumu | `/dashboard` örümcek + aktif tarama | FAIL 0 · WARN 3 · PASS 140 |
| Derin tarama (ZAP otomasyon planı) | `PROJECT_MANAGER` oturumu + CSRF token | 76 sayfa/API GET'i, 15 yazma ucu (gerçek JSON gövdeleri), örümceğin bulduğu 163 URL; aktif tarama 60 dk | Yüksek 0 · Orta 3 (düzeltildi) |
| Doğrulama (`zap-baseline.py`) | yok | `/login` ve `/api/v1/auth/features` düzeltmelerden sonra | Orta 0 |

Notlar:

- Klasik ZAP örümceği Next.js sayfalarındaki bağlantıları (istemci tarafında oluşturulan) izleyemediği için oturumlu tam tarama yalnızca iki sayfaya ulaştı. Bu yüzden derin taramada uç listesi denetleyicilerden çıkarılıp ZAP'a doğrudan verildi.
- Derin taramada oturum çerezi, CSRF token ve `Origin` başlığı ZAP'ın replacer kuralıyla her isteğe eklendi; böylece aktif tarama CSRF duvarında durmadan yazma uçlarının gövdelerine de saldırdı.
- Uygulama IP başına dakikada 300 istekle sınırlı (SECURITY §7). Aktif tarama tek iş parçacığı ve istek başına 210 ms gecikmeyle bu sınırın altında tutuldu (taramada `429` görülmedi). Bu hızda aktif tarama 60 dakikalık üst sınıra ulaştı; yani her kural her uca tamamen uygulanmış olmayabilir.
- Hariç tutulanlar: oturum kapatma, oturum/token silme, parola değiştirme/sıfırlama, MFA uçları (test oturumunu bozarlar), silme işlemleri, Git taşıma uçları (`/api/git/…`, ayrı protokol testleri var: `git-http.e2e-spec.ts`, `git-ssh.e2e-spec.ts`).
- Test hesabı ve verisi: geçici `PROJECT_MANAGER` kullanıcısı, `zap-…` adlı test projesi ve `demo` reposu. Gerçek şirket verisi kullanılmadı.

## 2. Bulgular ve yapılanlar

| # | Bulgu (ZAP kuralı) | Risk | Yer | Durum |
|---|---|---|---|---|
| 1 | CSP: Wildcard Directive (10055): `worker-src` tanımsız, `script-src`'deki `'strict-dynamic'`'e düşüyordu | Orta | tüm sayfalar | **Düzeltildi:** sayfa CSP'sine `worker-src 'none'` (arayüz worker çalıştırmıyor). Birim testi: `proxy.test.ts` |
| 2 | CSP: Wildcard / `script-src` / `style-src` unsafe-inline (10055): API yanıtlarında ve Nginx'in kendi `/api` → `/api/` yönlendirme sayfasında yalnızca Nginx'in temel CSP'si vardı | Orta | `/api`, API JSON yanıtları | **Düzeltildi:** API her yanıta `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'` koyar (dosya sunan uçlar kendi başlıklarını üstüne yazar, ham dosyada sandbox CSP korunur). Çıplak `/api` artık API'ye gider ve bu CSP'yle `404` döner. e2e: `security-phase9.e2e-spec.ts` |
| 3 | Information Disclosure - Sensitive Information in URL (10024): parola/kod alan formlarda `method` yoktu; sayfa yüklenmeden gönderilirse tarayıcı alanları GET sorgusu olarak (`/login?login=…&password=…`) gönderir ve parola URL'ye, tarayıcı geçmişine ve Nginx erişim günlüğüne düşer | Bilgi (ZAP) / bizim değerlendirmemizle **orta** | giriş, MFA, parola sıfırlama/belirleme, güvenlik ayarları formları | **Düzeltildi:** 10 forma `method="post"`. Test: `credential-forms.test.ts`. Canlıda: JS'siz POST `/login` → 200, günlükte parola yok |
| 4 | `/_next/static/` dosyalarına POST → Next.js `500` | (ZAP uyarısı yok; Nginx günlüğünde 70 adet 500) | statik dosyalar | **Düzeltildi:** Nginx bu yolda yalnızca GET/HEAD kabul eder, diğerleri `403` |
| 5 | Cross-Origin-Resource-Policy Header Missing (90004) | Düşük | tüm yanıtlar | **Düzeltildi:** Nginx `Cross-Origin-Resource-Policy: same-origin` ekler |
| 6 | Cross-Origin-Embedder-Policy Header Missing (90004) | Düşük | sayfalar | **Kabul edildi:** tüm kaynaklar aynı origin'den gelir ve uygulama cross-origin izolasyon gerektiren bir özellik (`SharedArrayBuffer` vb.) kullanmaz. `require-corp` ileride dış kaynak eklenirse sessizce kırılma riski getirir. |
| 7 | Cross Site Scripting Weakness (Persistent in JSON Response) (40014) | Düşük | dal adı, dal koruma deseni | **Kabul edildi:** Git `<script>…</script>` gibi dal adlarına izin verir. API bunları `application/json` + `nosniff` + yukarıdaki CSP ile döndürür; web React ile yalnızca metin olarak basar (I11). Çalıştırılabilir bir XSS yolu yok. |
| 8 | Absence of Anti-CSRF Tokens (10202) | Bilgi/Düşük | `/login` formu | **Kabul edildi:** giriş formu `fetch` ile JSON gönderir; oturumsuz uçlarda CSRF koruması `Origin`/`Referer` kontrolüdür (SECURITY §7). e2e: `auth.e2e-spec.ts`, `security-phase9.e2e-spec.ts` |
| 9 | Private IP Disclosure (2) | Düşük | `/api/v1/auth/sessions` | **Yanlış pozitif:** kullanıcı kendi oturumlarının IP'sini görür (tasarım gereği, SECURITY §5.3). |
| 10 | Non-Storable Content, Authentication Request Identified, User Agent Fuzzer | Bilgi | — | Beklenen davranış (`no-store`, giriş isteği). |

## 3. Bu fazdaki diğer güvenlik testleri (P9-11)

- **Bağımlılık denetimi:** `pnpm audit --audit-level high` CI'da her push'ta çalışır. Bulunan `effect` (GHSA-7589-6fvf-x4pw, yüksek) ve `minimatch` (GHSA-3924-r96c-gp9w, düşük) override ile kapatıldı; `pnpm audit` temiz.
- **Yönetim rotası kapsama testi** (`admin-route-coverage.spec.ts`): kaynaktaki her `v1/admin` denetleyicisi listede, her rota sistem rolü ister, hiçbiri `@Public` ya da PAT ile erişilebilir değil, `AUDITOR` yalnızca izin verilen yazma rotasını (audit zinciri doğrulama) çağırabilir. Mutasyon denemesi: test-email ucuna `AUDITOR` eklenince test kırıldı.
- **Faz 9 CSRF/Origin regresyonu** (`security-phase9.e2e-spec.ts`): uzlaştırma, test e-postası, audit doğrulama ve bildirim tercihi uçları CSRF token'sız, başka oturumun token'ıyla, yabancı ya da eksik `Origin` ile `403` verir ve hiçbir şey yazmaz; "şifremi unuttum" `Origin` ister; yönetim uçları PAT'i (`api:write` dahil) reddeder; kullanıcı metni yalnızca JSON olarak döner.

## 4. Tekrar çalıştırma

```bash
docker compose --profile full up -d --build --wait
# Kimliksiz tam tarama (raporlar geçerli dizine yazılır)
docker run --rm -v "$PWD":/zap/wrk:rw ghcr.io/zaproxy/zaproxy:stable \
  zap-full-scan.py -t http://host.docker.internal:8080/ -m 3 -I -r zap.html -J zap.json \
  -z "-config scanner.maxScanDurationInMins=15 -config replacer.full_list(0).description=origin -config replacer.full_list(0).enabled=true -config replacer.full_list(0).matchtype=REQ_HEADER -config replacer.full_list(0).matchstr=Origin -config replacer.full_list(0).regex=false -config replacer.full_list(0).replacement=http://127.0.0.1:8080"
```

Oturumlu derin tarama için geçici bir test kullanıcısının oturum çerezi ve CSRF token'ı ZAP otomasyon planındaki replacer kurallarına verilir; plan dosyası oturum bilgisi içerdiği için depoya konmaz ve tarama sonrası kullanıcı askıya alınır. Ham ZAP raporları da istek başlıklarını içerdiğinden depoda tutulmaz.
