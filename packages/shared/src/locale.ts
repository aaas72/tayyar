import { z } from 'zod';

/**
 * Interface languages (ADR-084). Turkish is the default; a person's choice is
 * a cookie for the browser and, once signed in, a setting on their account so
 * that e-mails and server messages can follow it.
 */
export const LOCALES = ['tr', 'en'] as const;
export const LocaleSchema = z.enum(LOCALES);
export type Locale = z.infer<typeof LocaleSchema>;
export const DEFAULT_LOCALE: Locale = 'tr';
export const LOCALE_COOKIE = 'tayyar_locale';

export const isLocale = (value: unknown): value is Locale => typeof value === 'string' && (LOCALES as readonly string[]).includes(value);

/** Each language in its own name, for the switch. */
export const LOCALE_NAMES: Record<Locale, string> = { tr: 'Türkçe', en: 'English' };

/** BCP 47 tag for Intl (dates, numbers). */
export const LOCALE_TAGS: Record<Locale, string> = { tr: 'tr-TR', en: 'en-GB' };
