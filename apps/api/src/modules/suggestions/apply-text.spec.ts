import { applyLineEdits, LineEditOverlapError, LineEditRangeError } from './apply-text.js';

describe('applyLineEdits (ADR-072 §4)', () => {
  it('replaces one line and a range; other lines stay', () => {
    expect(applyLineEdits('a\nb\nc\n', [{ start: 2, end: 2, lines: ['B'] }])).toBe('a\nB\nc\n');
    expect(applyLineEdits('a\nb\nc\nd\n', [{ start: 2, end: 3, lines: ['x', 'y', 'z'] }])).toBe('a\nx\ny\nz\nd\n');
  });

  it('several edits in any order, applied together', () => {
    expect(applyLineEdits('1\n2\n3\n4\n5\n', [{ start: 4, end: 5, lines: ['D'] }, { start: 1, end: 1, lines: ['A', 'A2'] }])).toBe('A\nA2\n2\n3\nD\n');
  });

  it('an empty suggestion deletes the lines', () => {
    expect(applyLineEdits('a\nb\nc\n', [{ start: 2, end: 2, lines: [] }])).toBe('a\nc\n');
    expect(applyLineEdits('a\nb', [{ start: 2, end: 2, lines: [] }])).toBe('a\n');
  });

  it('keeps CRLF files CRLF and the missing final newline missing', () => {
    expect(applyLineEdits('a\r\nb\r\nc', [{ start: 2, end: 2, lines: ['x', 'y'] }])).toBe('a\r\nx\r\ny\r\nc');
    expect(applyLineEdits('a\r\nb\r\nc', [{ start: 3, end: 3, lines: ['z', 'w'] }])).toBe('a\r\nb\r\nz\r\nw');
    expect(applyLineEdits('tek', [{ start: 1, end: 1, lines: ['tek satır'] }])).toBe('tek satır');
    // a mixed file: untouched lines keep their own ends
    expect(applyLineEdits('a\r\nb\nc\n', [{ start: 3, end: 3, lines: ['C', 'D'] }])).toBe('a\r\nb\nC\nD\n');
  });

  it('keeps a BOM and other text as is', () => {
    expect(applyLineEdits('﻿başlık\nsatır\n', [{ start: 2, end: 2, lines: ['<img src=x onerror=alert(1)>'] }])).toBe('﻿başlık\n<img src=x onerror=alert(1)>\n');
  });

  it('refuses overlapping edits and lines outside the file', () => {
    expect(() => applyLineEdits('a\nb\nc\n', [{ start: 1, end: 2, lines: [] }, { start: 2, end: 3, lines: [] }])).toThrow(LineEditOverlapError);
    expect(() => applyLineEdits('a\nb\n', [{ start: 3, end: 3, lines: [] }])).toThrow(LineEditRangeError);
    expect(() => applyLineEdits('', [{ start: 1, end: 1, lines: ['x'] }])).toThrow(LineEditRangeError);
  });
});
