import type { Metadata } from "next";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { AppShell } from "@/components/app-shell";
import { RepoNavProvider } from "@/lib/repo-nav";
import { THEME_COOKIE, themeAttribute } from "@/lib/theme";
import { SessionProvider } from "@/lib/session";
import { LocaleProvider } from "@/i18n";
import { LocaleSync } from "@/i18n/language-switch";
import { requestLocale } from "@/i18n/server";
import "./globals.css";

export const metadata: Metadata = {
  title: "Tayyar",
  description: "Self-hosted Git platform",
};

/**
 * The CSP nonce is per request (src/proxy.ts) and Next.js can only put it on
 * scripts rendered for that request, so no part of a page (not even a
 * partial-prerender shell) may come from the build. connection() in the root
 * layout makes every route render at request time; instant = false accepts
 * that navigations wait for the server.
 */
export const instant = false;

export default async function RootLayout({ children }: LayoutProps<"/">) {
  await connection();
  // The theme choice (ADR-046) goes on <html> so the first paint already has it.
  const theme = themeAttribute((await cookies()).get(THEME_COOKIE)?.value);
  // The language (ADR-084) too: <html lang> and the texts of the first paint.
  const locale = await requestLocale();
  return (
    <html
      lang={locale}
      data-theme={theme}
      className="h-full antialiased"
    >
      <body className="min-h-full flex flex-col">
        <LocaleProvider initial={locale}>
          <SessionProvider>
            <LocaleSync />
            <RepoNavProvider>
              <AppShell>{children}</AppShell>
            </RepoNavProvider>
          </SessionProvider>
        </LocaleProvider>
      </body>
    </html>
  );
}

