import type { Messages } from "@/i18n/dictionaries";

/** Values of a server text code, as the API returns them next to the code. */
export type TextParams = Readonly<Record<string, string | number>>;

type Words = Record<string, string | ((p: TextParams) => string)>;

/**
 * The words of a code the API stored or returned (ADR-084, stage 3) in the
 * dictionary `m`: `serverText(m, run.configError, run.configErrorParams)`.
 * Anything else (a row written before codes, a sentence from elsewhere) is
 * shown as it is.
 */
export function serverText(m: Messages, value: string, params?: TextParams | null): string {
  const codes = m.server.codes as Words;
  if (!Object.hasOwn(codes, value)) return value;
  const words = codes[value]!;
  return typeof words === "function" ? words(params ?? {}) : words;
}

/** The parameters that come with a code field; the shared types do not list them yet. */
export function paramsOf(dto: object, field: string): TextParams | null {
  const value = (dto as Record<string, unknown>)[field];
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as TextParams) : null;
}
