import { pagesErrorText } from './pages-texts.js';
import { SITE_PAGES } from './pages-site.controller.js';

const TURKISH = /[çğıöşüÇĞİÖŞÜ]/;

describe('Pages texts worded on the server (ADR-084)', () => {
  it('words an upload error for the runner in the run starter\'s language', () => {
    const text = { code: 'pages_file_too_large', params: { path: 'a.bin', max: '10 MB' } };
    expect(pagesErrorText(text, 'tr')).toBe('Dosya çok büyük: a.bin (en çok 10 MB).');
    expect(pagesErrorText(text, 'en')).toBe('File too large: a.bin (at most 10 MB).');
    expect(pagesErrorText({ code: 'pages_secrets', params: { list: 'x (Parola: ab…)', listEn: 'x (Password: ab…)' } }, 'en')).toBe(
      'Publishing refused, the files contain secrets: x (Password: ab…)',
    );
    expect(pagesErrorText({ code: 'pages_upload_interrupted' }, 'tr')).toBe('Yükleme yarıda kaldı.');
  });

  it('leaves an unknown code as it is', () => {
    expect(pagesErrorText({ code: 'something_new' }, 'en')).toBe('something_new');
  });

  it('every code and site page has an English text without Turkish letters', () => {
    for (const code of ['pages_tar_checksum', 'pages_tar_bad_path', 'pages_too_many_files', 'pages_site_too_large', 'pages_dir_and_file', 'pages_symlink', 'pages_hardlink', 'pages_unsupported_type', 'pages_empty', 'pages_env_file', 'pages_ci_folder_missing']) {
      const en = pagesErrorText({ code, params: { path: 'p', max: 3, files: '.env', folder: 'dist' } }, 'en');
      expect(en, code).not.toBe(code);
      expect(en, code).not.toMatch(TURKISH);
    }
    expect(Object.keys(SITE_PAGES.en)).toEqual(Object.keys(SITE_PAGES.tr));
    for (const [title, body] of Object.values(SITE_PAGES.en)) expect(`${title} ${body}`).not.toMatch(TURKISH);
  });
});
