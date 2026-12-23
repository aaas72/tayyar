import { describe, expect, it } from 'vitest';
import { indexableText } from './code-index.rules.js';

const enc = (s: string) => new TextEncoder().encode(s);

describe('indexableText (ADR-068 §3)', () => {
  it('keeps UTF-8 text and drops the BOM', () => {
    expect(indexableText(enc('const ş = 1;\nçağrı();\n'), 100)).toEqual({ ok: true, text: 'const ş = 1;\nçağrı();\n' });
    expect(indexableText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]), 100)).toEqual({ ok: true, text: 'a' });
    expect(indexableText(new Uint8Array(), 100)).toEqual({ ok: true, text: '' });
  });

  it('refuses binary, invalid UTF-8 and minified content', () => {
    expect(indexableText(new Uint8Array([0x61, 0x00, 0x62]), 100)).toEqual({ ok: false, reason: 'binary' });
    expect(indexableText(new Uint8Array([0x61, 0xff, 0x62]), 100)).toEqual({ ok: false, reason: 'not_utf8' });
    expect(indexableText(enc(`short\n${'x'.repeat(101)}\n`), 100)).toEqual({ ok: false, reason: 'long_lines' });
    expect(indexableText(enc('x'.repeat(100)), 100).ok).toBe(true);
  });
});
