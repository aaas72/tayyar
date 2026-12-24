import { DEFAULT_LOCALE, LOCALE_COOKIE, isLocale, type Locale } from "@tayyar/shared";
import { cookies } from "next/headers";
import { DICTIONARIES, type Messages } from "./dictionaries";

/**
 * The language of a request (ADR-084): the person's cookie, else the
 * installation's default (TAYYAR_DEFAULT_LOCALE), else English (ADR-085).
 */
export async function requestLocale(): Promise<Locale> {
  const cookie = (await cookies()).get(LOCALE_COOKIE)?.value;
  if (isLocale(cookie)) return cookie;
  const configured = process.env.TAYYAR_DEFAULT_LOCALE;
  return isLocale(configured) ? configured : DEFAULT_LOCALE;
}

export async function requestMessages(): Promise<Messages> {
  return DICTIONARIES[await requestLocale()];
}
