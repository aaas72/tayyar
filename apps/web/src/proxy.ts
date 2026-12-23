import { NextResponse, type NextRequest } from "next/server";
import { SECURITY_HEADERS, buildCsp, generateNonce } from "@/lib/csp";

/**
 * A fresh nonce per document request. Next.js reads it from the request's
 * Content-Security-Policy header and puts it on its own scripts and styles.
 */
export function proxy(request: NextRequest) {
  const nonce = generateNonce();
  const csp = buildCsp(nonce, process.env.NODE_ENV === "development");

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.headers.set(name, value);
  return response;
}

export const config = {
  matcher: [
    {
      // Not for the API (JSON, proxied to NestJS), raw files (the API sets
      // their own sandbox CSP, ADR-020), Git clients (<ns>/<repo>.git/…:
      // bodies must stream to the API untouched) or static assets.
      source: "/((?!api/|raw/|[^/]+/[^/]+\\.git/|_next/static|_next/image|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
