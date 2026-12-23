# Canlı öncesi yük testi (2026-12-17 / 2026-12-22)

Canlıya geçiş öncesi son iş ([PROJECT_STATUS](../PROJECT_STATUS.md), "Canlı öncesi çalışmalar"). Amaçlar: aynı anda çalışan kişi sayısı arttıkça sistem nerede zorlanıyor, kişiler tek bir NAT adresinin arkasındaysa hız sınırları sorun çıkarıyor mu, CI kuyruğu nasıl davranıyor?

## Ortam

- **Sunucu:** [kurulum provasındaki](INSTALL_REHEARSAL_2026-12.md) prova sunucusu (Ubuntu 24.04, ayrıcalıklı kap). Üretim compose dosyası ve üretim kaynak sınırları kullanıldı: API 2 CPU / 2 GB, PostgreSQL 2 CPU / 2 GB, web 1 CPU, `CI_RUNNER_MAX_JOBS=2`.
- **Sınırlama:** Sunucu, Docker Desktop'ın sanal makinesinde çalışıyor (10 çekirdek, 8 GB, arm64). Bu makineyi başka projelerin kapları da kullanıyordu. Mutlak süreler gösterge niteliğindedir; gerçek sunucuda tekrarlanmalıdır. Göreli sonuçlar (darboğaz, hata, kuyruk) geçerlidir.
- **Yük üreteci:** [`scripts/load-test.mjs`](../../scripts/load-test.mjs) ve [`scripts/load-test-run.sh`](../../scripts/load-test-run.sh). Üreteç sunucunun içinde çalışır. Her sanal kullanıcı nginx'e kendi kaynak IP'sinden bağlanır (`10.99.0.<n>`), yani şirket ağında ayrı kişiler gibi davranır. `nat` kipinde herkes tek IP'den gelir. Tüm akış HTTPS ve nginx üzerinden yürür; git de nginx'ten geçer.
- **Veri:** 50 kullanıcı ve ortak bir site reposu. Repo yaklaşık 2 MB: 80 HTML sayfası, 30 CSS dosyası, 30 JS dosyası, 15 görsel ve her kişiye bir dosya. Herkes repoda Developer. Repoda `.tayyar/ci.yml` var: her push'ta yaklaşık 1 saniyelik bir Node işi çalışır.

### Bir sanal kullanıcının döngüsü

Her eylemden sonra bekleme süresi var: "normal" kipte 3–10 sn, "busy" kipte 0,3–1 sn. Eylem dağılımı:

| Pay | Eylem |
|---|---|
| %60 | Sayfa görüntüleme: Next.js HTML, `auth/session`, bildirim sayısı ve sayfanın API çağrıları. Sayfalar: repo ana sayfası (repo, dallar, ağaç, README, sürümler), dosya, commit'ler, PR listesi, CI, ana sayfa, blame |
| %8 | Kod araması |
| %15 | Kişinin kendi dosyasını değiştirip kendi dalına `git push` yapması (her push bir CI çalışması başlatır) |
| %10 | PR açma, PR sayfası (ayrıntı, zaman çizelgesi, dosyalar), yorum, squash birleştirme, `git fetch` |
| %4 | Sıfırdan `git clone` |
| %3 | Bildirim listesi |

## Sonuçlar (düzeltilmiş sürüm, `1.0.0-rc3`)

Süreler milisaniyedir.

| Senaryo | İstek/sn | Hata | Sayfa API'si p95 | PR birleştirme p95 | push p95 | clone p95 | API CPU (en çok) | CI bekleme ort. / en çok |
|---|---|---|---|---|---|---|---|---|
| 10 kişi, normal, 3 dk | 5,8 | 0 | 21–100 | 117 | 358 | 272 | %8 | 2,3 / 4,7 sn |
| 25 kişi, normal, 3 dk | 14,1 | 0 | 15–82 | 428 | 406 | 275 | %65 | 2,1 / 5,0 sn |
| 50 kişi, normal, 3 dk | 26,4 | 0 | 17–100 | 201 | 438 | 523 | %98 | 2,7 / 5,4 sn |
| 50 kişi, **busy** (aşırı yoğun), 2 dk | 95,5 | 0 | 478–1 019 | 3 647 | 3 309 | 2 314 | **%206 (sınır)** | 15,9 / 23,2 sn; bitişte 36 iş kuyrukta |
| 10 kişi, tek IP (NAT), 2 dk | 5,6 | 0 | 13–39 | 143 | 311 | 286 | — | 2,5 / 5,0 sn |
| 25 kişi, tek IP (NAT), 2 dk | 12,6 | **5 giriş 429** | 11–103 | 200 | 338 | 241 | %99 | 2,5 / 4,9 sn |

- Tablodaki tek "hata" dışında 2xx olmayan yanıt yalnızca `pr.create 409 pull_request_exists`. Bu, test senaryosunun kendinden geliyor: kişinin dalında zaten açık bir PR var.
- PostgreSQL hiçbir senaryoda zorlanmadı: en çok %8 CPU, 12 bağlantı, 100 MB bellek. Web (Next.js) en çok %9 CPU, 110 MB. nginx %5.
- API belleği en çok 363 MB (sınır 2 GB).
- Sistemi kullanan 50 kişinin hepsinin aynı anda aktif olması, gerçekte beklenenden çok daha yüksek bir yük. Ürün sahibine göre gerçek kullanım bunun altında kalacak.

## Bulgular

### 1. Her push bir zombie süreç bırakıyordu (kritik, düzeltildi, [ADR-076](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-076))

- **Belirti:** İlk denemede (`rc2`) normal senaryolardan sonraki "busy" senaryo başladığında API hiçbir `git` sürecini başlatamaz oldu (`git could not be started (EAGAIN)`). Push, clone ve PR birleştirme durdu ve kendiliğinden düzelmedi. Push'lardan 8'i fark edilene kadar (yaklaşık 5 gün) asılı kaldı. Sebebi: pre-receive kancası olan Node süreci iş parçacığı açamadı. API'nin sağlık kontrolü de `unhealthy` oldu, çünkü kapta `exec` bile çalışmadı.
- **Neden:** API kabında 456 zombie `git` süreci birikmişti; `pids_limit` 512. `receive-pack` her push'tan sonra `git maintenance run --auto --detach` başlatıyor. Bu süreç kendini arka plana atınca sahipsiz kalıyor ve kabın 1 numaralı süreci olan Node'a bağlanıyor. Node bu süreci hiç toplamıyor. Aynı birikme staging'de de vardı: 18 zombie.
- **Düzeltme:** Push'lar artık `receive.autogc=false` ile çalışıyor (API ve git-ssh). Her kap Docker'ın init sürecini kullanıyor (`init: true`).
- **Doğrulama:** Düzeltmeden önce 3 push yeni 3 zombie bıraktı; sonra 0. Tüm seri (yaklaşık 830 push) boyunca API'nin süreç sayısı sabit 12 kaldı. Birim testleri `git-runner.spec` ve git-ssh `protocol.test`'te.

### 2. Zamanlanmış git bakımı hiç yazılmamış (açık)

[GIT_ENGINE §11](../architecture/GIT_ENGINE_DESIGN.md#11-bakım-ve-yedekleme) her repo için zamanlanmış `git maintenance run --task=gc --task=commit-graph --task=pack-refs` ve haftalık `fsck` örneklemesi öngörüyor. Repolar bu yüzden `gc.auto=0` ile oluşturuluyor. Ancak böyle bir iş kodda yok. Sonuç: repolar hiç sıkıştırılmıyor. Küçük push'lar (100 nesnenin altı) gevşek nesne olarak kalıyor; zamanla depolama büyüyor ve git işlemleri yavaşlıyor. Kısa vadede (haftalar) sorun değil. **Sıradaki iş olarak önerildi.**

### 3. Tek NAT adresinin arkasında giriş sınırı (bilgi, karar gerekirse)

- **Genel API sınırı:** "IP başına dakikada 300 istek" (SECURITY §7). Bu sınır her uç için ayrı sayılıyor (`@nestjs/throttler` anahtarı: sınıf + uç + IP). 25 kişi tek IP'den dakikada yaklaşık 690 API isteği yaptı, hiç 429 çıkmadı.
- **Giriş sınırı:** IP başına dakikada 20. 25 kişinin 10 saniye içinde aynı IP'den girmesi, 5 kişiye "çok fazla deneme" (429) yanıtı verdi. Kişi kısa bir süre sonra yeniden denediğinde girebilir; oturumlar uzun sürdüğü için bu yalnızca herkesin aynı anda girdiği anlarda olur.
- **Ne zaman önemli:** Yalnızca kullanıcılar sunucuya tek bir NAT adresi üzerinden ulaşıyorsa. VPN ve şirket içi ağ genellikle her kişiye ayrı adres verir. Canlıda nginx günlüğünde istemci adresleri bir kez kontrol edilmeli.

### 4. Kapasite ve darboğaz

- Darboğaz API'nin CPU'su. "Busy" senaryoda (95 istek/sn, gerçek kullanımın çok üstü) 2 CPU sınırına dayandı ve süreler 10 kat uzadı; yine de hata olmadı. Bu yükün büyük kısmı git süreçleri (push, clone, birleştirme).
- Normal kullanımda 50 kişi API'nin yaklaşık 1 CPU'sunu kullanıyor. Gerekirse `API_CPUS` artırılabilir; veritabanı tarafında yapılacak bir şey yok.

### 5. CI kuyruğu

- `CI_RUNNER_MAX_JOBS=2` ve 1 saniyelik işlerle, 50 kişiye kadar ortalama bekleme 2–3 sn. "Busy" senaryoda kuyruk birikti: ortalama 16 sn, bitişte 36 iş kuyrukta.
- Bu ölçümdeki işler 1 sn sürdü. Gerçek bir `npm ci && npm run build` 1–3 dakika sürer. 2 eşzamanlı iş ve 2 dakikalık işlerle saatte yaklaşık 60 iş çalışır; yoğun saatlerde kuyruk oluşabilir. Gerçek kullanımda CI bekleme süresi izlenmeli, gerekirse `CI_RUNNER_MAX_JOBS` artırılmalı (her iş 2 CPU / 4 GB alabilir).
- Aynı dala art arda push yapılınca eski çalışma iptal ediliyor: busy senaryoda 617 işin çoğu `CANCELLED`. Bu beklenen davranış ve kuyruğu hafifletiyor.

### 6. Arka plandaki sekmeler de soruyor (küçük, açık)

- CI çalışma sayfası iş sürerken 2–3 saniyede bir, PR kontrol kutusu ve Pages önizlemesi 5 saniyede bir yeniliyor; yani açık bir CI sayfası dakikada yaklaşık 50 istek demek. İş bitince yenileme duruyor.
- Ancak sekme arka plandayken de devam ediyor (bildirim zili bunu yapmıyor) ve kuyruk uzunsa bekleyen herkes soruyor. Yük açısından önemli değil (uç başına sınır, PostgreSQL boşta). İleride zil gibi görünür olmayan sekmede durdurulabilir.

## Kapsam dışı / ölçülmeyenler

- SSH üzerinden push ve clone yük altında ölçülmedi (yalnızca HTTPS). SSH sunucusu aynı git sertleştirmesini ve kancaları kullanır.
- Gerçek uzunlukta CI işleri (npm ci, derleme) ve Pages derlemeleri.
- Büyük repolar (yüzlerce MB, uzun geçmiş) ve büyük dosyalar.
- Gerçek sunucu donanımı (x86_64) ve şirket ağı. Betikler repoda; gerçek sunucuda veya staging'de aynı senaryolar tekrar çalıştırılabilir (aşağıda).

## Tekrar çalıştırma

Yalnızca test sunucusunda, gerçek veri olmayan bir kurulumda çalıştırılmalıdır. Betik 50 kullanıcı ve bir repo oluşturur.

```bash
# test sunucusunda, root olarak
ip link add lt0 type dummy && ip link set lt0 up
for i in $(seq 1 60); do ip addr add 10.99.0.$i/32 dev lt0; done
mkdir -p /root/load && cp /opt/tayyar/scripts/load-test.mjs /opt/tayyar/scripts/load-test-run.sh /root/load/
# /root/load/admin.json: {"username": "...", "password": "..."} (bir ADMIN; iş bitince silin)
NGINX=$(docker inspect -f '{{(index .NetworkSettings.Networks "tayyar_edge").IPAddress}}' tayyar-nginx-1)
docker run --rm --network host -e NGINX_HOST="$NGINX" -e LOAD_ORIGIN="https://<APP_ORIGINS'taki ilk adres>" \
  -v /root/load:/load -w /load node:20 node load-test.mjs setup 50
cd /root/load && NGINX_HOST="$NGINX" LOAD_ORIGIN="https://<...>" ./load-test-run.sh 25 180 normal multi n25
# sonuç: /root/load/results/n25.json (süreler), mon-n25.txt (kaynaklar), ci-n25.txt (CI kuyruğu)
```

İş bitince test kullanıcıları (`lt01`–`lt50`) askıya alınmalı ve `admin.json` ile `state.json` silinmelidir.
