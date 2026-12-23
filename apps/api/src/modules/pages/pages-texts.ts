import type { Locale } from '@tayyar/shared';
import type { ServerText, TextParams } from '../../core/i18n/server-text.js';

type Words = Record<string, (p: TextParams) => string>;

/**
 * Pages build errors worded on the server (ADR-084), for the one place the
 * API writes them itself: the runner's CI log line after an upload, in the
 * language of the person who started the run. The screens word the same
 * codes from the web dictionary (`server.codes`); keep both in step.
 */
const WORDS: Record<Locale, Words> = {
  tr: {
    pages_tar_checksum: () => 'Arşiv bozuk (başlık sağlaması tutmuyor).',
    pages_tar_bad_size: () => 'Arşiv bozuk (geçersiz boyut).',
    pages_tar_truncated: () => 'Arşiv eksik (dosya kesik).',
    pages_tar_header_too_large: () => 'Arşiv bozuk (çok büyük ek başlık).',
    pages_tar_bad_path: (p) => `Geçersiz dosya yolu: ${p.path}`,
    pages_tar_unnamed: () => 'Arşiv bozuk (adsız dosya).',
    pages_tar_duplicate: () => 'Arşivde aynı dosya iki kez var.',
    pages_tar_pax: () => 'Arşiv bozuk (PAX başlığı).',
    pages_tar_pax_size: () => 'Arşiv bozuk (PAX boyutu).',
    pages_file_too_large: (p) => `Dosya çok büyük: ${p.path} (en çok ${p.max}).`,
    pages_too_many_files: (p) => `Dosya sayısı sınırı aşıldı (en çok ${p.max}).`,
    pages_site_too_large: (p) => `Site boyutu sınırı aşıldı (en çok ${p.max}).`,
    pages_dir_and_file: (p) => `Aynı ad hem klasör hem dosya: ${p.path}`,
    pages_symlink: (p) => `Sembolik bağlantı yayınlanamaz: ${p.path}`,
    pages_hardlink: (p) => `Sabit bağlantı yayınlanamaz: ${p.path}`,
    pages_unsupported_type: (p) => `Desteklenmeyen dosya türü: ${p.path}`,
    pages_empty: () => 'Yayınlanacak dosya yok (klasör boş).',
    pages_env_file: (p) => `.env dosyası yayınlanamaz: ${p.files}`,
    pages_secrets: (p) => `Yayın reddedildi, dosyalarda gizli bilgi var: ${p.list}`,
    pages_ci_folder_missing: (p) => `CI işinden sonra klasör yok: ${p.folder}`,
    pages_upload_interrupted: () => 'Yükleme yarıda kaldı.',
  },
  en: {
    pages_tar_checksum: () => 'The archive is corrupt (header checksum mismatch).',
    pages_tar_bad_size: () => 'The archive is corrupt (invalid size).',
    pages_tar_truncated: () => 'The archive is incomplete (a file is cut off).',
    pages_tar_header_too_large: () => 'The archive is corrupt (extended header too large).',
    pages_tar_bad_path: (p) => `Invalid file path: ${p.path}`,
    pages_tar_unnamed: () => 'The archive is corrupt (a file without a name).',
    pages_tar_duplicate: () => 'The archive contains the same file twice.',
    pages_tar_pax: () => 'The archive is corrupt (PAX header).',
    pages_tar_pax_size: () => 'The archive is corrupt (PAX size).',
    pages_file_too_large: (p) => `File too large: ${p.path} (at most ${p.max}).`,
    pages_too_many_files: (p) => `Too many files (at most ${p.max}).`,
    pages_site_too_large: (p) => `The site is too large (at most ${p.max}).`,
    pages_dir_and_file: (p) => `The same name is both a folder and a file: ${p.path}`,
    pages_symlink: (p) => `A symbolic link cannot be published: ${p.path}`,
    pages_hardlink: (p) => `A hard link cannot be published: ${p.path}`,
    pages_unsupported_type: (p) => `Unsupported file type: ${p.path}`,
    pages_empty: () => 'Nothing to publish (the folder is empty).',
    pages_env_file: (p) => `A .env file cannot be published: ${p.files}`,
    pages_secrets: (p) => `Publishing refused, the files contain secrets: ${p.listEn ?? p.list}`,
    pages_ci_folder_missing: (p) => `No folder after the CI job: ${p.folder}`,
    pages_upload_interrupted: () => 'The upload was interrupted.',
  },
};

/** The words of a Pages error in `locale`; an unknown code stays as it is. */
export function pagesErrorText(text: ServerText, locale: Locale): string {
  const words = WORDS[locale][text.code];
  return words ? words(text.params ?? {}) : text.code;
}
