# Faz 16: Tarayıcıdan Dosya Düzenleme Uygulama Planı

> **Durum:** Tamamlandı, ürün sahibi onayladı (2026-12-13) ([test raporu](PHASE_16_TEST_REPORT.md)); plan onayı 2026-12-13: "onaylıyorum, kodlamaya başlayabilirsin" · **Tarih:** 2026-12-13 · **Onay:** Faz 15 onayı ve "sırada ne varsa ona devam edelim"; sayfa düzeni, editör ve varsayılan commit hedefi 2026-12-13
> İlgili: [ADR-067](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-067) · GitHub issue #2 · [ADR-043](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-043) · [ADR-064](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-064) · [GIT_ENGINE_DESIGN](../architecture/GIT_ENGINE_DESIGN.md) §7

Faz 16 ile DEVELOPER ve üstü kullanıcılar git komutu kullanmadan tarayıcıdan dosya oluşturur, düzenler, yeniden adlandırır, siler ve yükler. Her değişiklik kullanıcının adıyla bir commit olur. Korumasız dala doğrudan commit edilebilir; korumalı dalda değişiklik yeni bir dala gider ve pull request açılır. Push'un bütün kuralları (yetki, dal koruması, secret taraması, sınırlar) web commit'ine de uygulanır.

## 1. Kararlar

| # | Karar | Kaynak |
|---|---|---|
| 1 | Dosya görünümünde Düzenle/Sil; klasörde (boş repo dahil) Yeni dosya / Dosya yükle; yolu değiştirerek taşıma; çoklu yükleme tek commit | ADR-067 §1 |
| 2 | Yetki `repository.push` (DEVELOPER+); arşiv, bakım ve disk dolu durumları push'taki gibi reddedilir | §2 |
| 3 | Korumasız dalda varsayılan doğrudan commit; korumalı dalda yalnızca yeni dal + PR | §3, ürün sahibi kararı |
| 4 | Commit `hash-object` + `ls-tree`/`mktree` + `commit-tree` + CAS `update-ref`; yeni git alt komutu yok | §4 |
| 5 | Dal ilerlediyse yalnızca aynı dosyalar değiştiyse `409 file_changed`; değilse güncel ağacın üstüne kurulur | §5 |
| 6 | Dal kuralları, koruma ve secret taraması push'la aynı fonksiyonlarla, `update-ref`'ten önce | §6 |
| 7 | Dosya başına 10 MB, commit başına 25 MB ve 100 dosya; JSON + base64, uca özel gövde sınırı | §8 |
| 8 | Sade editör (yeni bağımlılık yok); üstte "Değişiklikleri kaydet…" → `<dialog>` penceresi | §11, ürün sahibi kararı |

## 2. Veri modeli

Yeni tablo yok. Commit'ler Git'te; audit kayıtları mevcut tabloda (`repository.file_committed`, `repository.file_commit_refused`).

## 3. API

| Uç | İş | İzin |
|---|---|---|
| `POST /v1/repos/:ns/:repo/commits` | değişiklik listesi (`put` metin/base64, `delete`, `move`), `branch`, `baseOid`, mesaj, açıklama, hedef (`direct` veya `{ newBranch, pullRequest }`); yanıt: commit, dal, varsa PR numarası | `repository.push` |
| `GET /v1/repos/:ns/:repo/edit-context?ref=&path=` | düzenleme için: dal mı, dal ucu, doğrudan commit'e izin var mı (koruma nedeniyle), önerilen dal adı, dosya metin mi ve boyutu, satır sonu | `repository.read` (izinler yanıt içinde) |

Hata kodları: `file_changed` (409, dosya listesiyle), `path_conflict` (409), `path_exists` (409), `path_not_found` (404), `branch_protected` (403, nedenle), `branch_exists` (409), `secret_detected` (422, maskeli bulgular), `too_large` (413/422), `not_a_branch` (422), `unsupported_entry` (422, symlink/submodule), `repository_archived` (403), `write_freeze` / `storage_full` (503).

## 4. İş kalemleri

| ID | İş | Test |
|---|---|---|
| P16-01 | ADR-067, plan; GIT_ENGINE §7, SECURITY (web commit kontrolleri), SYSTEM_ARCHITECTURE akışı, yol haritası, issue #2 | – |
| P16-02 | Paylaşılan şemalar: yol doğrulaması, değişiklik listesi, hedef, sınırlar, edit-context yanıtı | şema birim testleri (yol saldırı örnekleri) |
| P16-03 | `GitWriter.commitChanges`: blob yazma, alttan üste ağaç kurma, kip koruma, symlink/submodule reddi, boş repo, CAS | birim: gerçek `git` ile oluştur/düzenle/sil/taşı/çoklu/derin klasör/boş repo; `fsck --strict` |
| P16-04 | Web commit servisi: yetki, arşiv, yazma kapısı, dal kuralları, koruma, eşzamanlılık (`baseOid`), secret taraması, yeni dal + PR, `RefUpdatesService.applied`, audit; gövde sınırı | e2e: kabul kriterlerinin hepsi, push'la aynı ret durumları |
| P16-05 | `edit-context` ucu ve önerilen dal adı | e2e |
| P16-06 | Arayüz: dosya ve klasör görünümüne düğmeler, düzenleme sayfası (yol, sekmeler, sade editör, satır diff'i), `<dialog>` commit penceresi, kaydedilmemiş değişiklik uyarısı | bileşen testleri |
| P16-07 | Arayüz: yükleme sayfası (sürükle-bırak, klasörler, liste, sınır uyarıları), silme akışı, boş repo girişi | bileşen testleri |
| P16-08 | Duman testi (düzenle, taşı, sil, yükle, korumalı dalda PR, secret reddi, eşzamanlı düzenleme uyarısı, yetkisiz kullanıcı), README, test raporu, `PROJECT_STATUS` | duman testi, 0 CSP ihlali |

## 5. Çıkış kriterleri

| # | Kriter |
|---|---|
| P1 | DEVELOPER bir dosyayı düzenleyip korumasız dala commit eder; commit'in yazarı kullanıcı, mesajı girilen metin; yalnızca o dosya değişir, diğer dosyaların kipleri korunur |
| P2 | Yeni dosya, yeniden adlandırma/taşıma, silme ve çoklu yükleme (klasör yapısıyla) tek commit olarak çalışır; boş repoda ilk dosya oluşturulabilir |
| P3 | Korumalı dalda doğrudan commit seçeneği yoktur ve API reddeder; yeni dal + PR akışı çalışır |
| P4 | REPORTER/GUEST düğmeleri görmez, API'yi çağırırsa 403; repoyu göremeyen 404 |
| P5 | Secret içeren değişiklik reddedilir (push'taki kurallar ve işaret); değer hiçbir kayıtta yok; ref değişmez |
| P6 | Arşivli repoda ve yazma dondurmada düzenleme yapılamaz |
| P7 | Aynı dosyayı iki kişi düzenlerse ikincisi üzerine yazmaz, uyarı alır; başka bir dosyanın değişmesi kaydetmeyi engellemez |
| P8 | Web commit'i CI'ı ve Pages'i push gibi tetikler; açık PR'ın ucu güncellenir |
| P9 | Yol saldırıları (`..`, `.git`, mutlak yol, NUL, çakışma) ve sınır aşımı reddedilir; depo `fsck --strict` temiz |
| P10 | Duman testinde düzenleme, yükleme, PR ve ret akışları; 0 CSP ihlali; audit'te içerik yok |

## 6. Riskler

| Risk | Önlem |
|---|---|
| Web commit'i push kurallarını atlar | Aynı fonksiyonlar; e2e'de push ret durumlarının her biri web ucuna karşı da |
| Büyük istekler belleği zorlar | Uca özel akış sınırı, dosya ve toplam sınırları, yazma havuzu |
| Satır sonu veya kodlama bozulur | Satır sonu, BOM ve son satır korunur; geçersiz UTF-8 editörde açılmaz; birim testleri |
| Eşzamanlı düzenlemede veri kaybı | `baseOid` ile dosya düzeyinde karşılaştırma ve CAS; e2e |
| Reddedilen commit'lerin sahipsiz nesneleri | Ref'e bağlanmaz; `git maintenance`/`gc` temizler |
