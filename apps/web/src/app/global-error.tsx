"use client";

import { currentLocale, currentMessages } from "@/i18n";
import "./globals.css";

/**
 * Own root error page: Next.js' built-in one uses inline styles, which the
 * CSP blocks. Shows no error details (they stay in the server log). It
 * replaces the root layout (and its language provider), so it reads the
 * language the page last used.
 */
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const m = currentMessages().pages.error;
  return (
    <html lang={currentLocale()}>
      <body className="flex min-h-screen flex-col items-center justify-center gap-4 px-6">
        <h1 className="text-2xl font-semibold tracking-tight">{m.title}</h1>
        <button type="button" className="rounded-md border border-line px-4 py-2 text-sm" onClick={reset}>
          {m.retry}
        </button>
      </body>
    </html>
  );
}
