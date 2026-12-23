/**
 * Reads one cookie from a Cookie header. Only the session cookie is ever
 * read, so a full parser (and a dependency) is not needed. Returns the first
 * occurrence, like browsers send the most specific cookie first.
 */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      const value = part.slice(eq + 1).trim();
      return value.length > 0 ? value : undefined;
    }
  }
  return undefined;
}
