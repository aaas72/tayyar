import { describe, expect, it } from 'vitest';
import { extractSuggestion, splitSuggestion } from './suggestion.js';

describe('extractSuggestion (ADR-072 §2)', () => {
  it('finds one block with backticks or tildes, any fence length, CRLF too', () => {
    expect(extractSuggestion('Şöyle olsun:\n```suggestion\nconst a = 1;\n  b();\n```\nteşekkürler')).toEqual({ kind: 'one', lines: ['const a = 1;', '  b();'] });
    expect(extractSuggestion('~~~~suggestion\nx\n~~~~')).toEqual({ kind: 'one', lines: ['x'] });
    expect(extractSuggestion('```suggestion\r\nx\r\ny\r\n```\r\n')).toEqual({ kind: 'one', lines: ['x', 'y'] });
    expect(extractSuggestion('```` suggestion \n```\n````')).toEqual({ kind: 'one', lines: ['```'] });
  });

  it('an empty block deletes the lines; an unclosed block runs to the end', () => {
    expect(extractSuggestion('```suggestion\n```')).toEqual({ kind: 'one', lines: [] });
    expect(extractSuggestion('```suggestion\na\nb')).toEqual({ kind: 'one', lines: ['a', 'b'] });
  });

  it('strips the opening fence indentation from content lines', () => {
    expect(extractSuggestion('  ```suggestion\n    a\n b\nc\n  ```')).toEqual({ kind: 'one', lines: ['  a', 'b', 'c'] });
  });

  it('only the exact info string, only real fences', () => {
    expect(extractSuggestion('```ts\nx\n```')).toEqual({ kind: 'none' });
    expect(extractSuggestion('```suggestions\nx\n```')).toEqual({ kind: 'none' });
    expect(extractSuggestion('```suggestion ts\nx\n```')).toEqual({ kind: 'none' });
    expect(extractSuggestion('    ```suggestion\n    x\n    ```')).toEqual({ kind: 'none' });
    expect(extractSuggestion('``` suggestion ` x\n```')).toEqual({ kind: 'none' });
    expect(extractSuggestion('metin `` ```suggestion `` metin')).toEqual({ kind: 'none' });
    // a suggestion fence inside another fence is content
    expect(extractSuggestion('````md\n```suggestion\nx\n```\n````')).toEqual({ kind: 'none' });
    // a shorter fence does not close a longer one
    expect(extractSuggestion('````suggestion\n```\nx\n````')).toEqual({ kind: 'one', lines: ['```', 'x'] });
  });

  it('two blocks: none can be applied', () => {
    expect(extractSuggestion('```suggestion\na\n```\nve\n```suggestion\nb\n```')).toEqual({ kind: 'many' });
  });

  it('keeps markup as text', () => {
    expect(extractSuggestion('```suggestion\n<img src=x onerror=alert(1)></code>\n```')).toEqual({ kind: 'one', lines: ['<img src=x onerror=alert(1)></code>'] });
  });

  it('splitSuggestion cuts the text around the one block', () => {
    expect(splitSuggestion('Şöyle:\r\n```suggestion\r\nx\r\n```\r\nsonra\r\nbitti')).toEqual({ before: 'Şöyle:', lines: ['x'], after: 'sonra\nbitti' });
    expect(splitSuggestion('```suggestion\na')).toEqual({ before: '', lines: ['a'], after: '' });
    expect(splitSuggestion('```js\n```suggestion\n```\n')).toBeNull();
    expect(splitSuggestion('```suggestion\n```\n```suggestion\n```')).toBeNull();
  });
});
