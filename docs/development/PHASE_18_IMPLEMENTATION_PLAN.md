# Faz 18: Blame Görünümü Uygulama Planı

> **Durum:** Uygulandı ve onaylandı (2026-12-13: "Onaylıyorum, #5'e geç") ([test raporu](PHASE_18_TEST_REPORT.md)); plan onayı 2026-12-13: "Onaylıyorum, başla" · **Tarih:** 2026-12-13 · **Onay:** Faz 17 onayı ve "#4'e geç"; blok düzeni ("Solda bilgi sütunu") ve geçiş ("Kod | Blame seçici") 2026-12-13
> İlgili: [ADR-069](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-069) · GitHub issue #4 · [GIT_ENGINE_DESIGN](../architecture/GIT_ENGINE_DESIGN.md) §4, §6

Faz 18 ile kullanıcı bir dosyanın her satırını en son kimin, hangi commit'te değiştirdiğini görür. Aynı commit'ten gelen ardışık satırlar tek blokta toplanır. Blokta yazar, tarih, commit konusu ve "bu commit'ten önceki hâli" bağlantısı vardır.

## 1. Kararlar

| # | Karar | Kaynak |
|---|---|---|
| 1 | Adres `/<ns>/<repo>/blame/<ref>/<yol>`; `#L<n>` satır bağlantıları çalışır | ADR-069 §1 |
| 2 | Yeni alt komut `blame --porcelain --no-textconv --ignore-revs-file= <commit-oid> -- <yol>`; revizyon her zaman çözülmüş OID, repodaki yok sayma listesi sıfırlanır | §2 |
| 3 | Yalnızca metin dosyası; 1 MiB / 5.000 satır üstü `422 blame_too_large`; 10 sn üstü `503 blame_timeout` | §3 |
| 4 | Sonuç commit OID + yol anahtarıyla bellekte önbelleklenir (64 sonuç / 32 MB) | §4 |
| 5 | `repository.read`, göremeyen için `404`; okuma olduğu için audit yok | §5 |
| 6 | Solda bilgi sütunu (tarih, yazar, konu, kısa SHA), yaş şeridi (5 ton), "önceki hâli" bağlantısı; dosya başlığında Kod \| Blame seçici | §7, ürün sahibi kararı |

## 2. API

| Uç | İş | İzin |
|---|---|---|
| `GET /v1/repos/:ns/:repo/blame?ref=&path=` | blame: satırlar, aralıklar, commit bilgileri | `repository.read` (`404`), oturum veya `api:read` token |

Yanıt: `{ commit, path, lines, commits: { <oid>: { author, authorTime, summary, previous, boundary } }, ranges: [{ start, count, commit, originalStart }] }`. Hatalar: `ref_not_found`, `path_not_found` (404), `not_a_file`, `blame_binary`, `blame_too_large` (422), `blame_timeout` (503).

## 3. İş kalemleri

| ID | İş | Test |
|---|---|---|
| P18-01 | ADR-069, plan; GIT_ENGINE §6 satırı, yol haritası, issue #4 | – |
| P18-02 | Paylaşılan: blame yanıt şeması, sınırlar, yaş tonu hesabı | birim |
| P18-03 | `GitReader.blame`: `blame` alt komutu (izin listesi), porcelain ayrıştırıcı (aralıklar, `previous`, `boundary`, sekme ve özel karakterli satırlar, boş dosya), süre sınırı | birim, gerçek `git`: sonuç `git blame --line-porcelain` ile satır satır aynı (çok yazar, taşınan satır, yeniden adlandırma, ilk commit, CRLF, boş satırlar, Unicode) |
| P18-04 | Blame servisi ve ucu: ref çözümleme, yol doğrulama, ikili/boyut/satır sınırı, LRU önbellek, hata kodları | e2e: yetki (`404`), sınırlar, ikili, olmayan yol/ref, önbellek (ikinci çağrıda `git` yok), `api:read` token |
| P18-05 | Arayüz: blame sayfası (bilgi sütunu, yaş şeridi, önceki hâl bağlantısı, satır bağlantıları), dosya başlığında Kod \| Blame seçici, hata mesajları | bileşen testleri (XSS: yazar adı ve konu metin; aralıklar; önceki hâl adresi; seçici) |
| P18-06 | Duman testi (blame açılır, satır bağlantısı, önceki hâl, yetkisiz kullanıcı `404`), test raporu, `PROJECT_STATUS` | duman testi, 0 CSP ihlali |

## 4. Çıkış kriterleri

| # | Kriter |
|---|---|
| B1 | Blame sonucu `git blame` çıktısıyla birebir aynı (gerçek git reposunda birim test) |
| B2 | Aynı commit'ten gelen ardışık satırlar tek blokta; blokta yazar, kısa SHA (commit sayfasına bağlantı), konu, göreli tarih; yaş şeridi |
| B3 | "Bu commit'ten önceki hâli" bir önceki revizyonun blame'ini açar (yeniden adlandırılmış yolda da); ilk commit'te bağlantı yok |
| B4 | Dosya görünümünden Kod \| Blame seçiciyle geçilir; `#L<n>` blame'de satırı işaretler |
| B5 | İkili ve sınırı aşan dosyada anlaşılır mesaj; süre sınırı aşımı `503 blame_timeout`, sunucu takılmaz |
| B6 | Okuma yetkisi olmayan kullanıcı `404` alır; `api:read` token çalışır |
| B7 | Yazar adı, commit konusu ve satırlar yalnızca metin olarak gösterilir (XSS testi) |
| B8 | Duman testinde blame akışı; 0 CSP ihlali |

## 5. Riskler

- **Uzun geçmiş:** binlerce commit'lik bir dosyada `git blame` saniyeler sürebilir. Süre sınırı, süreç havuzu ve önbellek korur; kullanıcıya "tekrar deneyin" mesajı gösterilir.
- **`.mailmap`:** git'in varsayılanı uygulandığı için blame'deki yazar adı, commit sayfasındaki ham addan farklı olabilir (git ile aynı davranış).
