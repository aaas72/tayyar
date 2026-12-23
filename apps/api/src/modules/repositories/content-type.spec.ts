import { contentDisposition, decodeText, imageTypeOf } from './content-type.js';
import { BINARY_BYTES, PNG_BYTES } from '../../../test/helpers/git-fixture.js';

describe('content sniffing (ADR-020)', () => {
  it('recognises PNG, JPEG, GIF and WebP by signature only', () => {
    expect(imageTypeOf(PNG_BYTES)).toBe('image/png');
    expect(imageTypeOf(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0]))).toBe('image/jpeg');
    expect(imageTypeOf(Buffer.from('GIF89a....'))).toBe('image/gif');
    expect(imageTypeOf(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(imageTypeOf(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(imageTypeOf(Buffer.from('<html><script>alert(1)</script>'))).toBeNull();
    expect(imageTypeOf(Buffer.from(''))).toBeNull();
  });

  it('decodes UTF-8 text and refuses binary or invalid UTF-8', () => {
    expect(decodeText(Buffer.from('ğüşıöç\n'))).toBe('ğüşıöç\n');
    expect(decodeText(Buffer.from(''))).toBe('');
    expect(decodeText(BINARY_BYTES)).toBeNull();
    expect(decodeText(Buffer.from([0xc3, 0x28]))).toBeNull();
    expect(decodeText(PNG_BYTES)).toBeNull();
  });

  it('builds a safe Content-Disposition', () => {
    expect(contentDisposition('attachment', 'data.bin')).toBe(`attachment; filename="data.bin"; filename*=UTF-8''data.bin`);
    expect(contentDisposition('attachment', 'ü "x".bin')).toBe(`attachment; filename="_ _x_.bin"; filename*=UTF-8''%C3%BC%20%22x%22.bin`);
    expect(contentDisposition('attachment', 'a\r\nSet-Cookie: x')).not.toMatch(/[\r\n]/);
  });
});
