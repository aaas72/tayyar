/**
 * Content rules of the code search index (ADR-068 §3): what a blob must be
 * to be searched. Path rules (vendored, lock, secret, minified by name,
 * binary by extension) are `excludedByPath` in @tayyar/shared.
 */

export type TextSkip = 'binary' | 'not_utf8' | 'long_lines';

const decoder = new TextDecoder('utf-8', { fatal: true });

/** UTF-8 text without NUL bytes and without a line longer than `maxLineChars` (minified); the BOM is dropped. */
export function indexableText(bytes: Uint8Array, maxLineChars: number): { ok: true; text: string } | { ok: false; reason: TextSkip } {
  if (bytes.includes(0)) return { ok: false, reason: 'binary' };
  let text: string;
  try {
    text = decoder.decode(bytes);
  } catch {
    return { ok: false, reason: 'not_utf8' };
  }
  let start = 0;
  while (start <= text.length) {
    let end = text.indexOf('\n', start);
    if (end < 0) end = text.length;
    if (end - start > maxLineChars) return { ok: false, reason: 'long_lines' };
    start = end + 1;
  }
  return { ok: true, text };
}
