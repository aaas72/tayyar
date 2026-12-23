/**
 * Content Security Policy (SECURITY_ARCHITECTURE §8, P2-16).
 *
 * Base policy from the doc: default-src 'self'; script-src 'self' 'nonce-…';
 * object-src 'none'; frame-ancestors 'none'; base-uri 'none'. Additions
 * needed by Next.js and the UI:
 *  - 'strict-dynamic': chunks loaded by the nonce'd runtime are trusted.
 *  - style-src nonce: Next.js puts the nonce on the inline styles it emits.
 *  - img-src data: the TOTP QR code is rendered locally as a data: URL.
 *  - 'unsafe-eval' only in `next dev` (React debug stacks); never in builds.
 *  - worker-src 'none': the UI runs no workers; without it workers would fall
 *    back to script-src and its 'strict-dynamic' (ZAP 10055, P9-11).
 */
export function buildCsp(nonce: string, isDev: boolean): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** 128 random bits, base64. */
export function generateNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

/** Headers set on every HTML response next to the CSP. */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};
