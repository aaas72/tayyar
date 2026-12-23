# Faz 10 Güvenlik Taraması: ZAP (TLS), TLS ve İmaj Taraması (P10-04, P10-09, P10-10)

**Tarih:** 2026-12-08 · **Hedef:** yerel staging yığını (`docker-compose.prod.yml` + `docker-compose.staging.yml`, Nginx `https://127.0.0.1:8443`, staging CA'sıyla imzalı sertifika) · **Araçlar:** OWASP ZAP `ghcr.io/zaproxy/zaproxy:stable`, Trivy 0.69.3 (digest ile sabit), OpenSSL, curl, Node `tls`.

**Sonuç:** ZAP'ta FAIL 0, WARN 0. Dört imajda düzeltmesi olan yüksek veya kritik açık yok. TLS 1.0/1.1 reddediliyor. Tarayıcı duman testinde CSP ihlali 0.

## 1. ZAP tam tarama (HTTPS, kimliksiz)

| Tarama | Kapsam | Sonuç |
|---|---|---|
| `zap-full-scan.py -t https://host.docker.internal:8443/ -m 3` | örümcek 3 dk (23 URL) + aktif tarama (en çok 15 dk) | FAIL 0 · WARN 0 · PASS 113 · bilgi: User Agent Fuzzer |

Notlar:

- Faz 9'daki gibi `Origin` başlığı replacer kuralıyla eklendi (`https://127.0.0.1:8443`). Böylece aktif tarama Origin kontrolünde durmadı.
- **DOM XSS kuralı (40026) bu taramada çalıştırılmadı.** Kural ZAP konteyneri içinde bir tarayıcı açıyor ve ZAP her denemede bu noktada kapandı (üç deneme; `--shm-size=2g` ile de). Kural, kural dosyasında `IGNORE` ile atlandı (`SKIP: Cross Site Scripting (DOM Based) [40026]`). Faz 9 taraması bu kuralı içeriyordu. Faz 10'da arayüz kodunda DOM'a veri yazan yeni bir yol yok (yeni olan yalnızca Genel bakış'taki Alarmlar bölümü; metin React ile, `dangerouslySetInnerHTML` kullanılmadan basılır). Sayfa CSP'si nonce + `strict-dynamic`.
- Faz 9'un oturumlu derin taraması tekrarlanmadı. Faz 10'un uygulamaya eklediği tek uç `GET /api/v1/admin/alerts`'tir (yalnızca okuma, ADMIN/AUDITOR). Yönetim rotası kapsama testi (`admin-route-coverage.spec.ts`) bunu doğrular. Değişen asıl katman Nginx (TLS, başlıklar) olduğu için tarama ona yöneltildi.
- Komut (raporlar istek başlıkları içerdiği için depoda tutulmaz):

  ```bash
  printf '40026\tIGNORE\t(DOM XSS: ZAP daemon dies here)\n' > rules.tsv
  docker run --rm --shm-size=2g -v "$PWD":/zap/wrk:rw ghcr.io/zaproxy/zaproxy:stable \
    zap-full-scan.py -t https://host.docker.internal:8443/ -m 3 -I -c rules.tsv -r zap.html -J zap.json \
    -z "-config scanner.maxScanDurationInMins=15 -config replacer.full_list(0).description=origin -config replacer.full_list(0).enabled=true -config replacer.full_list(0).matchtype=REQ_HEADER -config replacer.full_list(0).matchstr=Origin -config replacer.full_list(0).regex=false -config replacer.full_list(0).replacement=https://127.0.0.1:8443"
  ```

## 2. Taramada bulunan ve düzeltilen

| # | Bulgu | Nasıl bulundu | Durum |
|---|---|---|---|
| 1 | `/raw` ve API yanıtlarında `Content-Security-Policy` ve `X-Content-Type-Options` **iki kez** (biri uygulamadan, biri Nginx'ten). İki CSP'de tarayıcı ikisini birden uygular (daha sıkı olan kazanır), açık değil ama yanlış. | Tarayıcı duman testi (HTTPS) | **Düzeltildi** (f02fdb1): Nginx güvenlik başlıkları `$upstream_http_*` üzerinden `map` ile eklenir; uygulama başlığı gönderdiyse Nginx eklemez. |
| 2 | Trivy: Node temel imajındaki npm'in içindeki `tar` vb. (20 bulgu) ve Alpine paketleri (7 bulgu), yüksek | İmaj taraması | **Düzeltildi**: çalışma imajlarında `apk upgrade`, npm/npx/corepack/yarn silindi. `migrate` imajı ayrı ve yalın bir aşama. CI her push'ta tarar. |
| 3 | MFA anahtar rotasyonu belgede vardı, kodda yoktu (yalnızca güncel anahtar okunuyordu) | Secret rotasyonu prosedürü yazılırken | **Düzeltildi** (9aef46e): ADR-056 §12, `mfa-rekey`, e2e testi, staging'de iki rotasyon. |
| 4 | SSH host anahtarları yedekte değil; felaket sonrası kullanıcılar host anahtarı uyarısı alırdı | DR tatbikatı hazırlığı | **Prosedürle kapatıldı**: anahtarlar bir kez sunucu dışına alınır (ADR-056 §14, DISASTER_RECOVERY.md). Tatbikatta parmak izi aynı kaldı. |

## 3. TLS ve başlıklar (J1)

| Kontrol | Sonuç |
|---|---|
| TLS 1.0, TLS 1.1 | El sıkışma reddedildi (curl `--tls-max`, Node `tls`) |
| TLS 1.2, TLS 1.3 | Çalışıyor; HTTP/2 (ALPN `h2`) |
| Staging CA'sı verilmeden bağlanan istemci | Sertifika doğrulaması başarısız (beklenen) |
| `http://…:8088/x?y` | `308` → `https://127.0.0.1:8443/x?y` |
| `Strict-Transport-Security` | `max-age=31536000`, yalnızca HTTPS yanıtlarında |
| Sayfa başlıkları | CSP (nonce, `strict-dynamic`), `X-Frame-Options: DENY`, COOP ve CORP `same-origin`, `nosniff`; hiçbiri iki kez değil |
| İzin listesi (`NGINX_ALLOWLIST`) | Liste dışındaki istemci `403`, listedeki `200` |
| Git HTTPS (`clone`/`push`, PAT) ve SSH | Çalışıyor (duman testi, DR tatbikatı) |

## 4. İmaj taraması (Trivy)

Trivy 0.69.3, digest `sha256:bcc376de8d77…58d1c` ile sabit (0.69.4–0.69.6 Mart 2026'da tedarik zinciri saldırısıyla ele geçirilmişti; bkz. GHSA-69fq-xp46-6x23). Taramalar `docker save` çıktısı üzerinden yapılır; Docker soketi tarayıcıya verilmez. Ölçüt: düzeltmesi olan yüksek veya kritik açık (`--ignore-unfixed`).

| İmaj | Boyut | Sonuç (2026-12-08, önbelleksiz yeniden derlemeden sonra) |
|---|---|---|
| `api` | 440 MB | 0 |
| `web` | 314 MB | 0 |
| `git-ssh` | 274 MB | 0 |
| `migrate` | 1,54 GB | 0 |

Bilinen sınır: `migrate` imajı Prisma CLI için geliştirme bağımlılıklarını da taşır (1,54 GB). Yalnızca kurulum ve güncellemede çalışır, sonra çıkar; ağı yalnızca `data`'dır.

## 5. Diğer kontroller

- **Secret'lar ortamda değil (J2):** her konteynerin `docker inspect` ortam değişkenleri tarandı; hiçbir secret değeri yok, yalnızca `*_FILE` yolları. İmaj katmanlarında secret yok (CI'da gitleaks, depo genelinde).
- **Sertleştirme (J4):** tüm servisler root olmayan kullanıcı, salt okunur kök dosya sistemi, `cap_drop: ALL`, `no-new-privileges`, bellek/CPU/süreç limitleri, log döndürme (10 MB × 5).
- **SMTP (J6):** STARTTLS ve sertifika doğrulaması; yanlış CA ile gönderim `ESOCKET` ile reddedildi, doğru CA ile yeniden denemede teslim edildi.
- **Tarayıcı duman testi (HTTPS):** 29 adım (giriş, MFA, proje, repo, PR, yönetim ekranları, Git HTTPS ve SSH); CSP ihlali 0, konsol hatası 0.
