import { ciConfigProblemText, isCiConfigProblem, type DeployFailure, type PasswordProblem } from "@tayyar/shared";
import { currentLocale, currentMessages } from "@/i18n/dictionaries";

/** Own keys only, so "constructor" is not a hit. */
const textIn = (group: object, code: string): string | undefined => (Object.hasOwn(group, code) ? (group as Record<string, string>)[code] : undefined);

/**
 * The text of a code a shared zod schema reported (ADR-084 stage 4), in the
 * current language: the rules dictionary, then the API error codes, then the
 * CI configuration codes kept in @tayyar/shared; anything else as it came.
 */
export function validationText(code: string): string {
  const m = currentMessages();
  return textIn(m.rules.validation, code) ?? textIn(m.errors.codes, code) ?? (isCiConfigProblem(code) ? ciConfigProblemText(code, currentLocale()) : code);
}

/** Whether a code has a text of its own (validationText would not return it unchanged). */
export const isKnownValidationCode = (code: string): boolean => validationText(code) !== code;

/** First issue of a failed safeParse, as text; `fallback` when there is none. */
export function issueText(error: { issues: readonly { message: string }[] } | undefined, fallback: string): string {
  const code = error?.issues[0]?.message;
  return code ? validationText(code) : fallback;
}

export const passwordProblemText = (problem: PasswordProblem): string => currentMessages().rules.passwordProblems[problem];

export const deployFailureText = (failure: DeployFailure): string => currentMessages().rules.deployFailures[failure];
