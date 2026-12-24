import { REFERENCE_LOCALE, type Locale } from "@tayyar/shared";
import { en } from "./messages/en";
import { tr, type Messages } from "./messages/tr";

export type { Messages };

/** Every dictionary; a new language is one more entry here and in LOCALES (ADR-084). */
export const DICTIONARIES: Record<Locale, Messages> = { tr, en };

/**
 * The language of code without React context (lib helpers such as
 * messageFor). The provider keeps it in step; tests start from the reference
 * dictionary.
 */
let current: Locale = REFERENCE_LOCALE;
export const currentLocale = (): Locale => current;
export const currentMessages = (): Messages => DICTIONARIES[current];
export function syncCurrentLocale(locale: Locale): void {
  current = locale;
}
