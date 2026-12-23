import { isLocale, type Locale } from '@tayyar/shared';

/** Values of a server text; plain strings and numbers, so they fit a JSON column. */
export type TextParams = Record<string, string | number>;

/**
 * A message the web shows in the viewer's language (ADR-084, stage 3): the
 * API stores and returns a stable code and its values, the web dictionary
 * (`server.codes`) holds the words. A row written before this may hold a
 * Turkish sentence instead of a code; the web shows such a value as is.
 */
export interface ServerText {
  code: string;
  params?: TextParams;
}

export const serverText = (code: string, params?: TextParams): ServerText => (params ? { code, params } : { code });

/** The language of generated content: the person's account language, else the installation's. */
export const localeOr = (locale: string | null | undefined, fallback: Locale): Locale => (isLocale(locale) ? locale : fallback);

/** The values of a stored code (a JSON object column), or null. */
export const textParams = (value: unknown): TextParams | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as TextParams) : null;
