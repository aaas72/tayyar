"use client";

import { LOCALE_COOKIE, LOCALE_TAGS, REFERENCE_LOCALE, type Locale } from "@tayyar/shared";
import { createContext, use, useCallback, useMemo, useState, type ReactNode } from "react";
import { DICTIONARIES, syncCurrentLocale, type Messages } from "./dictionaries";

export type { Messages };
export { currentLocale, currentMessages } from "./dictionaries";

/** The Set-Cookie text of a choice; a year, readable by the page, sent to the web server. */
export function localeCookie(locale: Locale, secure: boolean): string {
  return `${LOCALE_COOKIE}=${locale}; Max-Age=31536000; Path=/; SameSite=Lax${secure ? "; Secure" : ""}`;
}

interface LocaleContextValue {
  locale: Locale;
  messages: Messages;
  /** Switches at once (no reload) and remembers the choice in the cookie. */
  setLocale(locale: Locale): void;
}

const LocaleContext = createContext<LocaleContextValue | null>(null);

/** The root layout passes the language it read from the cookie, so the first paint is already in it. */
export function LocaleProvider({ initial, children }: { initial: Locale; children: ReactNode }) {
  const [locale, setState] = useState<Locale>(initial);
  syncCurrentLocale(locale);
  const setLocale = useCallback((next: Locale) => {
    syncCurrentLocale(next);
    document.cookie = localeCookie(next, window.location.protocol === "https:");
    document.documentElement.lang = next;
    setState(next);
  }, []);
  const value = useMemo(() => ({ locale, messages: DICTIONARIES[locale], setLocale }), [locale, setLocale]);
  return <LocaleContext value={value}>{children}</LocaleContext>;
}

function useLocaleContext(): LocaleContextValue {
  // Outside a provider (component tests): the reference dictionary, switching does nothing.
  return use(LocaleContext) ?? { locale: REFERENCE_LOCALE, messages: DICTIONARIES[REFERENCE_LOCALE], setLocale: () => undefined };
}

/** The texts of the current language: `const m = useMessages(); m.login.submit`. */
export const useMessages = (): Messages => useLocaleContext().messages;
export const useLocale = () => {
  const { locale, setLocale } = useLocaleContext();
  return { locale, setLocale, tag: LOCALE_TAGS[locale] };
};
