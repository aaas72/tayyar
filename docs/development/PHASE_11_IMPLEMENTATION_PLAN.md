# Faz 11: Issue Takibi Uygulama Planı

> **Durum:** Uygulanıyor · **Tarih:** 2026-12-08 · **Onay:** ürün sahibi yönü seçti (Faz 10 sonrası soru: "Issue takibi") ve ADR ile planı onayladı ("onaylıyorum issues kısmı bence çok önemli")
> İlgili: [ADR-058](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-058) · [ADR-042](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-042) (PR kalıpları) · [ADR-048](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-048) (e-posta) · [ADR-055](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-055) (arayüz) · [SECURITY §4.2](../architecture/SECURITY_ARCHITECTURE.md)

Faz 11, her repoya GitHub'daki gibi bir issue listesi ekler: hata ve istekler açılır, etiketlenir, birine atanır, üzerinde konuşulur ve bir PR merge edilince kendiliğinden kapanır. Pull request'lerin numara, sohbet, zaman çizelgesi, bildirim ve e-posta altyapısı yeniden kullanılır. Yeni servis veya bağımlılık yok.

## 1. Kararlar

| # | Karar | Kaynak |
|---|---|---|
| 1 | Kapsam: issue, yorum, etiket, atanan, kapanış nedeni, zaman çizelgesi, bildirim, filtreli liste, PR'dan kapatma. Milestone, şablon, pano, taşıma, tepki, silme yok | ADR-058 §1 |
| 2 | Numara PR'larla ortak (`#12` tek şeyi gösterir); sayaç `next_number` | §2 |
| 3 | `issue.create` REPORTER, `issue.triage` DEVELOPER, etiket tanımları MAINTAINER; yazar kendi issue'sunu düzenler ve kapatır | §3 |
| 4 | Etiketler repo düzeyinde; önerilen etiket seti bir tıkla | §4 |
| 5 | Atanan: repoyu okuyabilen etkin kullanıcı, en çok 10 | §5 |
| 6 | `closes/fixes/resolves/kapatır #N` olan PR varsayılan dala merge edilince issue kapanır; `#N` bağlantıya dönüşür | §6 |
| 7 | Zaman çizelgesi `issue_events`; audit yalnızca oluşturma/kapatma/düzenleme/yorum silme/etiket tanımı | §7–8 |
| 8 | Bildirimler: atandı, yorum, kapandı, yeniden açıldı; e-posta tercihe uyar | §9 |
| 9 | Arayüz terimi ve yerleşimi görsel maketlerle sorulur. **Seçim (2026-12-08):** terim "Issue'lar"; issue sayfası solda sohbet, sağda özellik paneli (atananlar, etiketler, bağlı PR'lar). Liste için önce üstte filtre çubuklu tek liste seçildi; ürün sahibi aynı gün **bölünmüş görünüm (gelen kutusu gibi)** seçeneğine geçti: solda dar liste, sağda seçili issue (özellikler sohbetin üstünde bir şeritte); dar ekranda liste ve issue sırayla görünür, issue ayrıca kendi sayfasında açılır | §12 |

## 2. Veri modeli (yeni migration `phase11_issues`)

| Tablo | Kolonlar (özet) | Kısıtlar |
|---|---|---|
| `issues` | `id`, `repository_id`, `number`, `title`, `body`, `author_id`, `state` (`OPEN`/`CLOSED`), `close_reason` (`COMPLETED`/`NOT_PLANNED`), `closed_by_id`, `closed_at`, `comment_count`, `created_at`, `updated_at` | `(repository_id, number)` tekil; başlık 1–256, gövde ≤ 65 536; kapalıysa neden ve zaman dolu, açıksa boş |
| `issue_comments` | `id`, `issue_id`, `author_id`, `body`, `edited_at`, `deleted_at`, `created_at` | gövde ≤ 65 536; silmede içerik boşaltılır |
| `issue_events` | `id`, `issue_id`, `actor_id`, `type`, `payload` (jsonb: etiket adı, eski/yeni başlık, PR numarası), `created_at` | `type` sabit liste |
| `labels` | `id`, `repository_id`, `name`, `color`, `description`, `created_at` | `(repository_id, lower(name))` tekil; renk `^#[0-9a-f]{6}$` |
| `issue_labels` | `issue_id`, `label_id` | PK ikisi; ters index |
| `issue_assignees` | `issue_id`, `user_id`, `created_at` | PK ikisi; ters index |
| `pull_request_issue_links` | `pull_request_id`, `issue_id` | PK ikisi; PR açıklaması kaydedildikçe yeniden yazılır |
| `notifications` | + `issue_id` (nullable FK, cascade) | tür listesine 4 issue türü |
| `repositories` | `next_pr_number` → `next_number` | – |

`tayyar_app` yetkileri mevcut tablolardaki gibi (`SELECT/INSERT/UPDATE/DELETE` yalnızca gerekenler; `issue_events` yalnızca `INSERT/SELECT`). Silme politikası: repo silinince hepsi cascade; kullanıcı `Restrict` (kullanıcılar silinmez, askıya alınır).

## 3. API (özet)

| Uç | İzin |
|---|---|
| `GET …/issues?state=&labels=&assignee=&author=&q=&sort=&page=` | `repository.read` |
| `POST …/issues` | `issue.create` |
| `GET …/issues/:number` (PR ise `{ redirect: "pull" }`) | `repository.read` |
| `PATCH …/issues/:number` (başlık, açıklama) | yazar veya `issue.triage` |
| `POST …/issues/:number/close` `{reason}`, `…/reopen` | yazar veya `issue.triage` |
| `PUT …/issues/:number/labels`, `PUT …/issues/:number/assignees` | `issue.triage` |
| `GET/POST …/issues/:number/comments`, `PATCH/DELETE …/comments/:id` | `repository.read` / `comment.create` / yazar / `repository.settings` |
| `GET/POST/PATCH/DELETE …/labels`, `POST …/labels/suggested` | okuma `repository.read`, yazma `repository.settings` |
| `GET /api/v1/user/issues?filter=assigned\|created` | oturum (yalnızca erişebildiği repolar) |

Şemalar `@tayyar/shared`'de (zod), route kapsama testleri genişletilir.

## 4. İş kalemleri

| ID | İş | Test |
|---|---|---|
| P11-01 | ADR-058, plan, yol haritası (Faz 11), SYSTEM_ARCHITECTURE kapsam, DATABASE_DESIGN, SECURITY §4.2 | – |
| P11-02 | Migration ve şema; sayaç yeniden adlandırma; `tayyar_app` yetkileri | e2e şema: kısıtlar, tekillik, ortak sayaç (issue ve PR aynı transaction'da sırayla numara alır), yetkiler |
| P11-03 | İzinler (`issue.create`, `issue.triage`), matris testi | Unit: rol × izin matrisi; arşivli repoda yazma yok |
| P11-04 | Issue çekirdeği: oluştur, listele (filtreler, sayılar, sıralama), detay, düzenle, kapat (neden)/yeniden aç, PR numarasına yönlendirme | e2e: her rol için izinler, `404` gizleme, filtre kombinasyonları, sayfalama, ortak numara |
| P11-05 | Yorumlar ve zaman çizelgesi | e2e: yorum, düzenleme, yumuşak silme, başkasının yorumunu silme izni, olay sırası |
| P11-06 | Etiketler (tanım CRUD, önerilen set) ve issue'ya etiket/atanan | e2e: tekillik (harf duyarsız), en çok 20/10, atananın erişimi, silinen etiketin issue'lardan kalkması |
| P11-07 | PR'dan kapatma ve `#N` bağlantıları | Unit: anahtar kelime ayrıştırma (`closes #1, fixes #2`, kod bloğu içindekiler sayılmaz); e2e: web merge'i ve doğrudan push ile merge'de kapanma, varsayılan dal dışına merge'de kapanmama, başka repodaki `#N` yok sayılır |
| P11-08 | Bildirimler ve e-posta | e2e: alıcılar, eylemi yapana yok, askıdaki/erişimsiz kullanıcıya yok, e-postada yorum metni yok |
| P11-09 | Audit ve rate limit | e2e: audit kayıtları ve metadata'da gövde yok; dakikada 30 sınırı |
| P11-10 | Arayüz: maketler → ürün sahibi seçimi; repo sekmesi, liste, yeni issue, detay, kenar paneli, etiket ayarları, panoda "Bana atananlar" | Bileşen testleri; erişilebilirlik (klavye, kontrast); CSP |
| P11-11 | Duman testine issue akışı; demo verisine örnek issue'lar | Tarayıcı duman testi (geliştirme ve staging HTTPS), 0 CSP ihlali |
| P11-12 | Test raporu, PROJECT_STATUS, README | – |

## 5. Tamamlanma kriterleri

| # | Kriter |
|---|---|
| K1 | REPORTER issue açar ve yorum yapar; DEVELOPER etiketler, atar, kapatır; MAINTAINER etiket tanımlarını yönetir; repoyu göremeyen her uçta `404`; arşivli repoda yazma `403` |
| K2 | Issue ve PR numaraları bir repoda tekil ve ardışık; eşzamanlı oluşturmada çakışma yok |
| K3 | Liste filtreleri (durum, etiket, atanan, yazar, metin) ve sayılar doğru; sayfa 25 |
| K4 | `closes #N` içeren PR varsayılan dala merge edilince issue "tamamlandı" ile kapanır (web merge'i ve doğrudan push); diğer durumlarda kapanmaz |
| K5 | Zaman çizelgesi tüm değişiklikleri doğru sırayla gösterir |
| K6 | Bildirimler doğru alıcılara; e-posta tercihe uyar ve içerik sızdırmaz |
| K7 | Audit kayıtları yazılır, gövde içermez; audit zinciri sağlam |
| K8 | Arayüz ürün sahibinin seçtiği maketle uyumlu; bileşen testleri; duman testinde 0 CSP ihlali |
| K9 | Faz 1–10 testleri geçer; CI yeşil; staging'de yığın yeni migration'la açılır, yedek/geri yükleme issue'ları taşır |

## 6. Riskler

| Risk | Önlem |
|---|---|
| Sayaç yeniden adlandırması PR oluşturmayı bozar | Migration ve PR servisi aynı commit'te; mevcut PR e2e'leri ve ortak sayaç testi |
| Liste sorguları büyük repolarda yavaşlar | Index'ler (§2), sayfa 25, `ILIKE` için en az 2 karakter; gerekirse ileride `pg_trgm` (ADR ile) |
| `closes #N` yanlış kapatma | Yalnızca aynı repo, yalnızca varsayılan dal, yalnızca merge; kod bloklarındaki metin sayılmaz; kapanış zaman çizelgesinde PR'ı gösterir ve yeniden açılabilir |
