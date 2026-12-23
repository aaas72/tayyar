/**
 * Server texts (ADR-084, stage 3): codes the API stores and returns instead
 * of sentences (CI configuration errors, Pages build errors, advisory import,
 * dependency scan and code search failures), worded here; `lib/server-text`
 * picks the text, an unknown value (rows from before) is shown as it is.
 * Texts with values take the code's parameters.
 */
type P = Readonly<Record<string, string | number | undefined>>;

/** Where in `.tayyar/ci.yml`: "5. satır (jobs.build): ", "Dosya: ". */
const at = (p: P) => `${p.line ? `${p.line}. satır` : "Dosya"}${p.path ? ` (${p.path})` : ""}: `;

/** What people bring over from GitHub Actions (ADR-060 §2). */
const KEY_HINTS: Readonly<Record<string, string>> = {
  uses: "Hazır eylemler (uses:) desteklenmiyor; komutu run: ile yazın. Kod zaten çalışma dizininde.",
  "runs-on": "Makine yerine imaj seçilir: image: node:22 gibi.",
  needs: "İşler arası bağımlılık (needs:) bu sürümde yok; işler paralel çalışır.",
  strategy: "Matris (strategy:) bu sürümde yok.",
  with: "with: yalnızca hazır eylemlerle kullanılır; desteklenmiyor.",
};
const hint = (key: unknown) => (Object.hasOwn(KEY_HINTS, String(key)) ? ` ${KEY_HINTS[String(key)]}` : "");

export const server = {
  codes: {
    ci_config_too_large: (p: P) => `Dosya en çok ${p.kb} KB olabilir.`,
    ci_config_not_utf8: "Dosya UTF-8 değil.",
    ci_config_yaml: (p: P) => `${at(p)}YAML hatası (${p.detail}).`,
    ci_config_aliases: "YAML takma adları (&/*) desteklenmiyor.",
    ci_config_empty: "Dosya boş.",
    ci_config_required: (p: P) => `${at(p)}"${p.field}" alanı gerekli.`,
    ci_config_expected_text: (p: P) =>
      `${at(p)}Metin bekleniyordu; YAML "${p.value}" değerini ${p.kind === "boolean" ? "mantıksal değer" : "sayı"} olarak okudu. Tırnak içine alın: "${p.value}".`,
    ci_config_unknown_key: (p: P) => `${at(p)}Bilinmeyen alan "${p.key}".${hint(p.key)}`,
    ci_config_invalid: (p: P) => `${at(p)}${p.message}`,
    ci_config_not_file: (p: P) => `${p.path} bir dosya olmalı.`,
    ci_config_missing: (p: P) => `${p.path} bu commit'te yok.`,
    ci_config_image_refused: (p: P) =>
      `"${p.job}" işinin imajı (${p.image}) izinli değil; ${p.allowed ? `izinli olanlar: ${p.allowed}` : "izinli imaj yok"}. Yönetici izin listesine ekleyebilir.`,

    pages_tar_checksum: "Arşiv bozuk (başlık sağlaması tutmuyor).",
    pages_tar_bad_size: "Arşiv bozuk (geçersiz boyut).",
    pages_tar_truncated: "Arşiv eksik (dosya kesik).",
    pages_tar_header_too_large: "Arşiv bozuk (çok büyük ek başlık).",
    pages_tar_bad_path: (p: P) => `Geçersiz dosya yolu: ${p.path}`,
    pages_tar_unnamed: "Arşiv bozuk (adsız dosya).",
    pages_tar_duplicate: "Arşivde aynı dosya iki kez var.",
    pages_tar_pax: "Arşiv bozuk (PAX başlığı).",
    pages_tar_pax_size: "Arşiv bozuk (PAX boyutu).",
    pages_file_too_large: (p: P) => `Dosya çok büyük: ${p.path} (en çok ${p.max}).`,
    pages_too_many_files: (p: P) => `Dosya sayısı sınırı aşıldı (en çok ${p.max}).`,
    pages_site_too_large: (p: P) => `Site boyutu sınırı aşıldı (en çok ${p.max}).`,
    pages_dir_and_file: (p: P) => `Aynı ad hem klasör hem dosya: ${p.path}`,
    pages_symlink: (p: P) => `Sembolik bağlantı yayınlanamaz: ${p.path}`,
    pages_hardlink: (p: P) => `Sabit bağlantı yayınlanamaz: ${p.path}`,
    pages_unsupported_type: (p: P) => `Desteklenmeyen dosya türü: ${p.path}`,
    pages_folder_missing: (p: P) => `Klasör bu commit'te yok: ${p.folder}`,
    pages_commit_unreadable: "Commit okunamadı.",
    pages_extract_timeout: "Dosyalar zamanında çıkarılamadı (süre aşıldı).",
    pages_empty: "Yayınlanacak dosya yok (klasör boş).",
    pages_env_file: (p: P) => `.env dosyası yayınlanamaz: ${p.files}`,
    pages_secrets: (p: P) => `Yayın reddedildi, dosyalarda gizli bilgi var: ${p.list}`,
    pages_repo_deleted: "Repo silindi.",
    pages_unexpected: "Yayın hazırlanırken beklenmeyen bir hata oldu.",
    pages_files_gone: "Dosyalar yedekte yok; yeniden yayın için CI'ı yeniden çalıştırın.",
    pages_ci_folder_missing: (p: P) => `CI işinden sonra klasör yok: ${p.folder}`,
    pages_upload_interrupted: "Yükleme yarıda kaldı.",

    advisory_busy: "Başka bir içe aktarma sürüyor; biraz sonra yeniden deneyin.",
    advisory_sync_disabled: "Çevrimiçi güncelleme kapalı (ADVISORY_SYNC_ENABLED).",
    advisory_no_records: (p: P) => `Arşivde ${p.ecosystem} için açık kaydı yok; ekosistemi ve dosyayı kontrol edin.`,
    advisory_unexpected: "İçe aktarma sırasında beklenmeyen bir hata oldu.",
    advisory_zip_not_zip: "Dosya bir ZIP arşivi değil.",
    advisory_zip_corrupt: "Arşiv bozuk ya da yarım.",
    advisory_zip_too_large: "Arşiv izin verilen boyutu aşıyor (sıkıştırma oranı ya da toplam boyut).",
    advisory_zip_too_many_entries: "Arşivde çok fazla dosya var.",
    advisory_zip_unsupported: "Arşiv desteklenmeyen bir biçimde (şifreli ya da farklı sıkıştırma).",
    advisory_download_http: (p: P) => `Arşiv indirilemedi (HTTP ${p.status}).`,
    advisory_download_too_large: "İndirilen arşiv izin verilen boyutu aşıyor.",
    advisory_download_failed: "Arşiv indirilemedi (bağlantı hatası ya da zaman aşımı).",

    scan_repo_missing: "Repo diskte bulunamadı.",
    scan_unexpected: "Tarama sırasında beklenmeyen bir hata oldu.",
    code_index_repo_missing: "Repo diskte bulunamadı.",
    code_index_unexpected: "Dizinleme sırasında beklenmeyen bir hata oldu.",
  },
  /** The bucket of the smaller languages in a repository's language bar. */
  otherLanguage: "Diğer",
};
