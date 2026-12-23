# Faz 13 Test Raporu: Push'ta Secret Taraması

> **Tarih:** 2026-12-12 · **Kapsam:** P13-01 – P13-07 ([plan](PHASE_13_IMPLEMENTATION_PLAN.md), [ADR-064](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-064)) · **Durum:** Ürün sahibi onayladı (2026-12-12)

## 1. Özet

Her push sunucuya kaydedilmeden önce secret için taranıyor. Tarama pre-receive kararında, dal korumasından sonra yapılıyor. Yalnızca bu push'un getirdiği commit'lerin eklenen satırları okunuyor: `git log -p -U0 <yeni uçlar> --not --all`, karantinadaki nesnelerle.

- **Kurallar** (bağımlılık yok, `modules/secret-scan/secret-rules.ts`):
  - özel anahtar blokları;
  - AWS (erişim ve gizli anahtar), GitHub, GitLab, Slack (token, webhook), Google API, Stripe canlı anahtar, OpenAI, Anthropic, npm, SendGrid, Twilio;
  - Tayyar token'ı (sağlama toplamıyla doğrulanıyor);
  - parolalı bağlantı adresleri (yerel veritabanı ve kullanıcı adı = parola hariç);
  - gizli adlı değişkene atanmış yüksek entropili değerler;
  - doldurulmuş `.env` dosyaları.
- **Sayılmayanlar:** yer tutucular (`changeme`, `<…>`, `${…}`, `your_…`, `example` …), `.env.example`/`.sample`/`.template`, kilit dosyaları, `*.min.js`, kaynak haritaları ve `node_modules`.
- **Sonuç:**
  - Bulguda push reddediliyor.
  - Git istemcisine Türkçe yazılanlar: en fazla 20 bulgu (commit, dosya:satır, kural, ilk 4 karakter ve uzunluk) ve ne yapılacağı.
  - Değer hiçbir yerde yok: mesajda maskeli; audit'te kural, yol, satır ve commit var; logda yalnızca kural adları.
- **Çıkış yolları:**
  - satırda `tayyar:allow-secret` işareti;
  - repo ayarlarında "Güvenlik" kartından kapatma (MAINTAINER ve üstü; varsayılan açık; `repository.secret_scan_changed` audit'i).
- **Sınırlar:**
  - Tarama 30 sn / 64 MB'ı aşarsa push uyarıyla kabul ediliyor ve audit'e `git.push.secret_scan_incomplete` yazılıyor. 4 KB'tan uzun satırlar atlanıyor.
  - Git nesneleri okuyamazsa push reddediliyor (`secret_scan_failed`), hook'un kendisi gibi.

Migration: `20261212090000_phase13_secret_scan` (`repositories.secret_scan_enabled`, varsayılan `true`). Yeni bağımlılık yok.

| Paket | Test | Sonuç |
|---|---|---|
| `packages/shared` | 280 | ✅ 280/280 |
| `apps/api` unit (Faz 13: +32; kurallar, yer tutucular, maskeleme, işaret, dosya atlama, düşmanca satırlarda hız, diff okuyucu) | 549 | ✅ 549/549 |
| `apps/api` e2e (gerçek PostgreSQL ve `git`; Faz 13: +6, 1 yeni dosya; hook testi gerçek commit'e çevrildi) | 658 | ✅ 656/656, 2 atlandı (Docker testleri, Faz 12'deki gibi) |
| `apps/runner` | 40 | ✅ 36/36, 4 atlandı (Docker'sız) |
| `apps/web` (Faz 13: +1; Güvenlik kartı) | 368 | ✅ 368/368 |
| Tarayıcı duman testi (geliştirme, Chrome; push adımına secret reddi ve işaretle kabul eklendi) | 33 adım | ✅ 33/33, CSP ihlali 0, beklenmeyen konsol hatası 0 |
| gitleaks (yeni dosyalar; test secret'ları çalışma anında birleştiriliyor) | – | ✅ bulgu yok |

## 2. Çıkış kriterleri

| # | Kriter | Kanıt |
|---|---|---|
| M1 | Bilinen biçimde bir secret içeren push reddedilir; mesajda dosya:satır ve kural var, değer yok | e2e `M1, M6` (AWS anahtarı ve parolalı adres, iki bulgu, ref değişmedi); duman testi (web origin üzerinden HTTPS push) |
| M2 | Yer tutucular ve `.env.example` push'u durdurmaz | e2e `M2, M3`; birim "ignores …" (12 durum) |
| M3 | `tayyar:allow-secret` işaretli satır push'u durdurmaz | e2e `M2, M3`; birim; duman testi |
| M4 | Tarama kapalı repoda push kabul edilir; açma/kapama audit'te | e2e `M4` (DEVELOPER 403, MAINTAINER kapatır/açar, audit `enabled`); web bileşen testi |
| M5 | Sunucuda zaten olan commit'ler yeniden taranmaz | e2e `M5` (eski secret'lı commit'ten yeni dal ve etiket kabul) |
| M6 | Audit ve loglarda secret değeri yok | e2e `M1, M6` (reponun tüm audit kayıtları ve istemci çıktısı aranıyor); birim (bulgu nesnesinde değer yok) |
| M7 | Sınır aşımında push uyarıyla kabul edilir ve audit'e yazılır | e2e `M7`; hata durumunda ret: e2e "fail closed" |

## 3. Bilinen sınırlar

- Bilinmeyen biçimdeki bir secret yakalanmayabilir; tarama bir kaza önleyici, garanti değil (ADR-064, Sonuçlar).
- Geçmişteki commit'ler sonradan taranmıyor; web'den yapılan değişiklikler (README, merge) taranmıyor; commit mesajları taranmıyor (ADR-064 §7).
- Mesajlar Türkçe; Git istemcisinde `LC_ALL=C` olsa da UTF-8 olarak geliyor (duman testi bu ortamda çalıştı).
