/**
 * Log masking (ADR-060 §8, §12): every value of the job's secrets, and every
 * line of a multi-line one, becomes ***. Values shorter than 4 characters
 * are not masked (they would hide ordinary output). A guard against
 * accidents, not a security boundary: a job can always transform a secret.
 */
export const MASK = '***';
const MIN_MASKED = 4;

export function maskTerms(secrets: readonly string[]): string[] {
  const terms = new Set<string>();
  for (const value of secrets) {
    for (const part of [value, ...value.split(/\r?\n/)]) {
      const trimmed = part.trim();
      if (trimmed.length >= MIN_MASKED) terms.add(trimmed);
    }
  }
  // Longest first: a secret that contains another is masked whole.
  return [...terms].sort((a, b) => b.length - a.length);
}

export function maskLog(content: string, terms: readonly string[]): string {
  let out = content;
  for (const term of terms) if (out.includes(term)) out = out.split(term).join(MASK);
  return out;
}

/** Cuts `text` to at most `maxBytes` of UTF-8 without splitting a character. */
export function cutUtf8(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString('utf8');
}
