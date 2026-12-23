import { CSRF_HEADER_NAME, type PasswordProblem } from "@tayyar/shared";
import { currentMessages } from "@/i18n/dictionaries";
import { isKnownValidationCode, passwordProblemText, validationText } from "./validation";

/**
 * Browser-side API client. Every call goes to the same-origin `/api` path
 * (Next.js dev proxy or Nginx), cookies are HttpOnly and sent by the
 * browser; nothing is kept in localStorage or sessionStorage. The CSRF
 * token lives only in this module's memory and is refreshed from
 * GET /api/v1/auth/session whenever the session changes.
 */
let csrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly problems: PasswordProblem[] = [],
    readonly retryAfterSeconds?: number,
    /** the whole error body, for codes that carry more (index, reasons, requirements) */
    readonly details: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

type Method = "GET" | "POST" | "PATCH" | "DELETE" | "PUT";

/** `raw`: a file sent as the body itself (advisory archive upload, ADR-074 §2) instead of JSON. */
export async function api<T>(path: string, options: { method?: Method; body?: unknown; raw?: { data: Blob; type: string } } = {}): Promise<T> {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = { Accept: "application/json" };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.raw) headers["Content-Type"] = options.raw.type;
  if (method !== "GET" && csrfToken) headers[CSRF_HEADER_NAME] = csrfToken;

  const res = await fetch(path, {
    method,
    headers,
    body: options.raw ? options.raw.data : options.body === undefined ? undefined : JSON.stringify(options.body),
    credentials: "same-origin",
    cache: "no-store",
  });
  if (res.status === 204) return undefined as T;
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const body = (data ?? {}) as { message?: unknown; problems?: PasswordProblem[] };
    const code = typeof body.message === "string" ? body.message : Array.isArray(body.message) ? "validation_failed" : "http_error";
    const retry = Number(res.headers.get("retry-after"));
    throw new ApiError(res.status, code, body.problems ?? [], Number.isFinite(retry) && retry > 0 ? retry : undefined, body as Record<string, unknown>);
  }
  return data as T;
}

/** The text of `code` in a dictionary group (own keys only, so "constructor" is not a hit). */
export function lookup(group: object, code: string): string | undefined {
  return Object.hasOwn(group, code) ? (group as Record<string, string>)[code] : undefined;
}

/** Message for an error in the current language, without echoing anything the user typed. */
export function messageFor(error: unknown): string {
  const m = currentMessages().errors;
  if (!(error instanceof ApiError)) return m.network;
  if (error.status === 429) return error.retryAfterSeconds ? m.tooManyRetryAfter(error.retryAfterSeconds) : m.tooMany;
  if (error.code === "password_policy" && error.problems.length > 0) {
    return error.problems.map(passwordProblemText).join(" ");
  }
  if (error.code === "validation_failed") return schemaIssueText(error.details.message) ?? m.codes.validation_failed;
  return lookup(m.codes, error.code) ?? lookup(currentMessages().rules.validation, error.code) ?? m.unexpected;
}

/**
 * The API's validation pipe answers `message: ["path: code", …]` (ADR-084
 * stage 4): the first code the interface has a text for, in its language.
 */
function schemaIssueText(messages: unknown): string | undefined {
  if (!Array.isArray(messages)) return undefined;
  for (const entry of messages) {
    if (typeof entry !== "string") continue;
    const at = entry.lastIndexOf(": ");
    const code = at === -1 ? entry : entry.slice(at + 2);
    if (isKnownValidationCode(code)) return validationText(code);
  }
  return undefined;
}

/**
 * `next` parameter after login: only same-origin absolute paths, so the
 * login page cannot be used as an open redirect.
 */
export function safeNextPath(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  try {
    const url = new URL(value, "http://same.invalid");
    const path = `${url.pathname}${url.search}`;
    // dot segments can turn "/.//evil.example" into "//evil.example", which the router opens as another site
    return url.origin === "http://same.invalid" && !path.startsWith("//") ? path : "/";
  } catch {
    return "/";
  }
}
