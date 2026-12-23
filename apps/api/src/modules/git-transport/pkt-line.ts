/** Git pkt-line framing (gitprotocol-common): 4 hex digits of length, then the payload. */
export function pktLine(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  return Buffer.concat([Buffer.from((payload.length + 4).toString(16).padStart(4, '0'), 'ascii'), payload]);
}

export const FLUSH_PKT = Buffer.from('0000', 'ascii');
