import type { Locale } from '@tayyar/shared';

/**
 * The runner's own lines in a job's log and its short error texts (ADR-084):
 * in the language of whoever triggered the run, as the lease says. Turkish
 * is the reference; job output is never translated.
 */
const tr = {
  image: (image: string) => `İmaj: ${image}`,
  pulling: 'İmaj indiriliyor…',
  pullFailedLine: (message: string) => `İmaj indirilemedi: ${message}`,
  pullFailed: (image: string) => `İmaj indirilemedi: ${image}`,
  setupFailed: (cmd: string, code: number) => `hazırlık komutu başarısız (${cmd}, çıkış ${code})`,
  sourceReady: (sha: string, branch: string) => `Kaynak kod hazır: ${sha} (${branch})`,
  stepExited: (code: number) => `Adım ${code} çıkış koduyla bitti.`,
  error: (message: string) => `Hata: ${message}`,
  runnerError: (message: string) => `Çalıştırıcı hatası: ${message}`,
  timeout: (minutes: number) => `Süre aşıldı (${minutes} dk).`,
  shutdown: 'Çalıştırıcı durduruldu; iş yarıda kaldı.',
  disk: (gb: number) => `İş disk sınırını aştı (${gb} GB yazılabilir); büyük dosyaları silin ya da yöneticinizden sınırı yükseltmesini isteyin.`,
  pagesUploading: (path: string) => `Pages: ${path} klasörü yükleniyor…`,
  pagesReady: 'Pages: yüklendi, yayın hazırlandı.',
  pagesRejected: (error: string) => `Pages: yayın reddedildi: ${error}`,
  pagesSkipped: 'Pages: bu commit için yayın gerekmiyor.',
  pagesFailed: (message: string) => `Pages: yüklenemedi: ${message}`,
};

export type RunnerMessages = typeof tr;

const en: RunnerMessages = {
  image: (image) => `Image: ${image}`,
  pulling: 'Pulling image…',
  pullFailedLine: (message) => `Could not pull the image: ${message}`,
  pullFailed: (image) => `Could not pull the image: ${image}`,
  setupFailed: (cmd, code) => `setup command failed (${cmd}, exit ${code})`,
  sourceReady: (sha, branch) => `Source ready: ${sha} (${branch})`,
  stepExited: (code) => `Step exited with code ${code}.`,
  error: (message) => `Error: ${message}`,
  runnerError: (message) => `Runner error: ${message}`,
  timeout: (minutes) => `Timed out (${minutes} min).`,
  shutdown: 'The runner stopped; the job was interrupted.',
  disk: (gb) => `The job exceeded its disk limit (${gb} GB writable); delete large files or ask your administrator to raise the limit.`,
  pagesUploading: (path) => `Pages: uploading the ${path} folder…`,
  pagesReady: 'Pages: uploaded, the deployment is ready.',
  pagesRejected: (error) => `Pages: deployment refused: ${error}`,
  pagesSkipped: 'Pages: no deployment needed for this commit.',
  pagesFailed: (message) => `Pages: upload failed: ${message}`,
};

export const RUNNER_MESSAGES: Record<Locale, RunnerMessages> = { tr, en };

/** An unknown or missing language (an older API) gets Turkish. */
export const runnerMessages = (locale: string | undefined): RunnerMessages => (locale === 'en' ? en : tr);
