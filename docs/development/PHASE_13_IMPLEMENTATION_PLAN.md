# Faz 13: Push'ta Secret Taraması Uygulama Planı

> **Durum:** Uygulandı, ürün sahibi onayladı (2026-12-12) ([test raporu](PHASE_13_TEST_REPORT.md)) · **Tarih:** 2026-12-12 · **Onay:** ürün sahibi (Faz 12 onayı ve "çalışmalara başlayabilirsin"; sıra 2026-12-08'de konuşulmuştu)
> İlgili: [ADR-064](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-064) · [ADR-040](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-040) §7 · [ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060) §8 · [GIT_ENGINE_DESIGN](../architecture/GIT_ENGINE_DESIGN.md) §9 · [SECURITY_ARCHITECTURE](../architecture/SECURITY_ARCHITECTURE.md) §6

Faz 13, API anahtarı, parola veya `.env` dosyası içeren bir push'u, sunucuya ve diğer klonlara ulaşmadan durdurur. Push yapan kişiye neyin nerede bulunduğunu (değeri göstermeden) ve ne yapması gerektiğini Türkçe anlatır.

## 1. Kararlar

| # | Karar | Kaynak |
|---|---|---|
| 1 | Tarama pre-receive kararında, dal korumasından sonra; yalnızca bu push'la gelen commit'lerin eklenen satırları | ADR-064 §1 |
| 2 | Kendi kural listemiz (bağımlılık yok); yer tutucular, kilit dosyaları, küçültülmüş ve ikili dosyalar sayılmaz | §2 |
| 3 | Bulguda ret; en fazla 20 bulgu, maskeli önizleme, Türkçe çözüm adımları | §3 |
| 4 | `tayyar:allow-secret` satır işareti; repo ayarında kapatma (varsayılan açık, audit'li) | §4 |
| 5 | 30 sn / 64 MB / 4 KB satır sınırı; aşılırsa uyarıyla kabul ve audit | §5 |
| 6 | Audit'te kural, yol, satır, commit var; değer yok | §6 |

## 2. Veri modeli (migration `phase13_secret_scan`)

| Tablo | Değişiklik |
|---|---|
| `repositories` | + `secret_scan_enabled boolean not null default true` |

## 3. API

| Uç | Değişiklik | İzin |
|---|---|---|
| `GET …/repos/:ns/:repo` | yanıtta `secretScanEnabled` | `repository.read` |
| `PATCH …/repos/:ns/:repo` | `secretScanEnabled` alanı; değişiklik `repository.secret_scan_changed` audit'i | `repository.settings` |
| İç: `POST /internal/hooks/pre-receive` | karara secret taraması eklenir | hook token |

## 4. İş kalemleri

| ID | İş | Test |
|---|---|---|
| P13-01 | Kural motoru: kurallar, yer tutucu ayıklama, entropi, `tyrp_` doğrulaması, maskeleme, satır işareti, dosya atlama | birim: her kural için doğru/yanlış pozitif |
| P13-02 | Diff okuyucu: `git log -p -U0 --not --all` çıktısını commit/dosya/satıra ayırır; sınırlar | birim (örnek çıktı) + e2e |
| P13-03 | pre-receive entegrasyonu, Türkçe mesaj, audit | e2e: ret, işaretle kabul, mevcut commit yeniden taranmaz, audit'te değer yok |
| P13-04 | `secret_scan_enabled` kolonu, PATCH, audit | e2e: yetki, kapalıyken kabul |
| P13-05 | Repo ayarları: "Güvenlik" kartında tarama anahtarı | bileşen testi |
| P13-06 | Dokümanlar: SECURITY §6, GIT_ENGINE §9, README'de "push reddedildi" yardımı | – |
| P13-07 | Duman testi: secret içeren push reddi, işaretle kabul; test raporu | duman testi, 0 CSP ihlali |

## 5. Çıkış kriterleri

| # | Kriter |
|---|---|
| M1 | Bilinen biçimde bir secret içeren push reddedilir; mesajda dosya:satır ve kural var, değer yok |
| M2 | Yer tutucular ve `.env.example` push'u durdurmaz |
| M3 | `tayyar:allow-secret` işaretli satır push'u durdurmaz |
| M4 | Tarama kapalı repoda push kabul edilir; açma/kapama audit'te |
| M5 | Sunucuda zaten olan commit'ler yeniden taranmaz (yeni dal açmak eski secret'la reddedilmez) |
| M6 | Audit ve loglarda secret değeri yok (testle aranır) |
| M7 | Sınır aşımında push uyarıyla kabul edilir ve audit'e yazılır |
