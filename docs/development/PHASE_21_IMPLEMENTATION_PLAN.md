# Faz 21: CODEOWNERS Uygulama Planı

> **Durum:** Uygulandı ve onaylandı (2026-12-14: "Onaylıyorum, #20'deki sıradakine geç"; [test raporu](PHASE_21_TEST_REPORT.md)); plan onayı 2026-12-14: "Onaylıyorum, başla" · **Tarih:** 2026-12-14 · **Onay:** Faz 20 onayı ve "#20'deki sıradakine geç"; onay kuralı ("Her dosya için sahiplerinden biri"), yazar tek sahipse ("O dosya için sahip onayı aranmasın"), gösterim ("Dosya başlığında etiket", "Dosyanın üstünde uyarı kutusu") 2026-12-14

Kaynak: GitHub issue #8, [ADR-073](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-073).

Repodaki `CODEOWNERS` dosyası "şu klasörün sahibi şu kişiler" der. Bu dosyalara dokunan PR'lara sahipler otomatik reviewer olarak eklenir. Korunan dalda istenirse her değişen dosya için sahiplerinden birinin onayı zorunlu olur.

## 1. Kararlar

| # | Karar | ADR-073 |
|---|---|---|
| 1 | Dosya: `.tayyar/CODEOWNERS`, `.github/CODEOWNERS`, `CODEOWNERS`, `docs/CODEOWNERS` (ilk bulunan); en fazla 64 KiB ve 2 000 satır | §1 |
| 2 | GitHub uyumlu desenler, son eşleşen satır geçerli; yalnızca kullanıcı adları; `!`, `[ ]`, takım ve e-posta satır hatası | §2 |
| 3 | Hedef dalın `CODEOWNERS`'ı esas; PR kendi kuralını gevşetemez; taşınan dosyada iki yol da sayılır | §3 |
| 4 | Geçerli sahip: etkin ve `review.approve` izni olan; diğerleri eklenmez, onayı aranmaz, hata olarak gösterilir | §4 |
| 5 | PR açılınca, yeni commit'te ve "incelemeye hazır"da sahipler reviewer olur (yazar hariç, `is_code_owner`); kaldırılmaz | §5 |
| 6 | Kural "Kod sahibi onayı zorunlu": her dosya için sahiplerinden biri; yazar dışında sahip yoksa aranmaz; eksikse `409 merge_blocked` (`code_owners`) | §6 |
| 7 | Değişen dosyalar başlığında "Sahipler: …"; reviewer listesinde "kod sahibi"; `CODEOWNERS` görünümünde üstte uyarı kutusu; koruma formunda seçenek | §7 |
| 8 | `GET …/pulls/:number/code-owners`, `GET …/code-owners?ref=`; `PullRequirements.codeOwners` | §8 |
| 9 | Audit `pull_request.code_owners_requested`; koruma kuralı kaydı yeni alanla | §9 |
| 10 | Önbellek (LRU); en fazla 3 000 değişen dosya, fazlası birleştirmeyi gerekçesiyle engeller | §10 |

## 2. Veritabanı

Migration `phase21_code_owners`:

- `protected_branches.require_code_owner_review boolean NOT NULL DEFAULT false`.
- `pull_request_reviewers.is_code_owner boolean NOT NULL DEFAULT false`.
- `pull_request_events.type` CHECK listesine `code_owners_requested`.

## 3. İş kalemleri

| ID | İş | Test |
|---|---|---|
| P21-01 | ADR-073, plan; DATABASE_DESIGN (kolonlar, olay), SYSTEM_ARCHITECTURE (kod sahipliği akışı), SECURITY (hedef dal sürümü, erişim), GIT_ENGINE (değişen yollar okuması), yol haritası, issue #8 | – |
| P21-02 | Paylaşılan: `parseCodeOwners` (satır hataları, sınırlar), `ownersOf(path)` (gitignore kuralları, son eşleşen); şemalar (`PullCodeOwners`, `CodeOwnersFile`, koruma alanı, `PullRequirements.codeOwners`) | birim: GitHub belgelerindeki örneklerle tablo testleri (kök bağlama, klasör, `*`, `**`, `?`, derinlik, son eşleşen, sahipsiz satır, `\#`, geçersizler) |
| P21-03 | Migration; `GitReader.changedPaths` (merge base → head, `-z`, taşınanlarda iki yol); `CodeOwnersService`: hedef daldan dosyayı bulma ve okuma, önbellek, geçerli sahipler | birim; e2e: dosya yerleri ve öncelik, boyut sınırı |
| P21-04 | Otomatik inceleyen: PR açılışı, push (ref olayları), "incelemeye hazır"; bildirim, olay, audit; erişimi olmayan ve yazar eklenmez; sınır | e2e: açılışta ve push'ta eklenme, taslakta eklenmeme, erişimsiz kullanıcı, yazar, tekrar yok, kaldırılan kişi geri eklenmez mi (aynı head'de) |
| P21-05 | Zorunlu sahip onayı: koruma kuralı alanı (API ve doğrulama), birleştirme koşulu, `409 merge_blocked` `code_owners` ve eksik gruplar; `GET …/pulls/:number/code-owners`; `GET …/code-owners?ref=` | e2e: onaysız `409` ve eksik adlar, bir sahibin onayı yeter, eskiyen onay sayılmaz, yazar tek sahip → aranmaz, PR'daki `CODEOWNERS` değişikliği kuralı gevşetemez, okuyamayan `404` |
| P21-06 | Arayüz: değişen dosyalar başlığında sahip etiketi, reviewer listesinde "kod sahibi", birleştirme kutusunda eksik sahipler, koruma formunda seçenek, zaman çizelgesi olayı | bileşen testleri |
| P21-07 | Arayüz: `CODEOWNERS` dosya görünümünde uyarı kutusu (satır numarasına bağlantı) | bileşen testleri (XSS: desende ve kullanıcı adında `<img onerror>`) |
| P21-08 | Duman testi, test raporu, `PROJECT_STATUS` | duman testi, 0 CSP ihlali |

## 4. Çıkış kriterleri

| # | Kriter |
|---|---|
| T1 | Desen eşleştirme GitHub kurallarıyla aynı sonucu verir (son eşleşen satır geçerli); tablo tabanlı birim testleri |
| T2 | PR açılınca ve yeni commit gelince değişen dosyaların sahipleri reviewer olarak eklenir; yazar ve repoya erişimi olmayan kullanıcı eklenmez |
| T3 | Kural açıkken kod sahibi onaylamadan merge `409 merge_blocked` ile reddedilir ve eksik sahipler adıyla listelenir; her dosya için sahiplerinden birinin onayı yeter |
| T4 | `CODEOWNERS` hedef daldaki sürümden okunur; PR'ın değiştirdiği `CODEOWNERS` kuralı gevşetemez |
| T5 | Yazarın tek sahip olduğu dosya için sahip onayı aranmaz; genel onay kuralı geçerli kalır |
| T6 | Değişen dosyalar sekmesinde dosyanın sahipleri ve onay durumu görünür |
| T7 | `CODEOWNERS` görünümünde geçersiz satırlar ve kullanıcılar satır numarasıyla listelenir; metin olarak (XSS testi) |
| T8 | Yetki: okuyamayan `404`; audit kaydı var, metadata'da dosya içeriği yok |
| T9 | Duman testinde kod sahibi akışı; 0 CSP ihlali |

## 5. Kapsam dışı

- Takım/grup sahipliği (`@proje/ekip`) ve e-posta ile sahip.
- Sahiplerin dosya listesinde (kod sayfasında) gösterilmesi.
- Taslak PR'da otomatik inceleme isteği (hazır olunca istenir).
