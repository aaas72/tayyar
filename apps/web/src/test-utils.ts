import { vi } from "vitest";

export interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

type Responder = (call: FetchCall) => { status: number; body?: unknown; headers?: Record<string, string> };

/** Replaces global fetch with a router over (method, path); records every call. */
export function mockApi(routes: Record<string, Responder | { status: number; body?: unknown; headers?: Record<string, string> }>) {
  const calls: FetchCall[] = [];
  const fetchMock = vi.fn(async (input: string, init: RequestInit = {}) => {
    const call: FetchCall = {
      url: input,
      method: init.method ?? "GET",
      headers: (init.headers ?? {}) as Record<string, string>,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const key = `${call.method} ${input.split("?")[0]}`;
    const route = routes[key];
    if (!route) return new Response(JSON.stringify({ message: "authentication_required" }), { status: 401 });
    const res = typeof route === "function" ? route(call) : route;
    return new Response(res.status === 204 ? null : JSON.stringify(res.body ?? {}), {
      status: res.status,
      headers: { "content-type": "application/json", ...res.headers },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

export const sessionInfo = (overrides: { state?: string; role?: string; mfaEnabled?: boolean; mfaRequired?: boolean; mfaAvailable?: boolean; id?: string; codeSearch?: boolean; locale?: "tr" | "en" | null } = {}) => ({
  user: {
    id: overrides.id ?? "00000000-0000-7000-8000-000000000001",
    username: "ayse",
    displayName: "Ayşe Yılmaz",
    email: "ayse@example.test",
    systemRole: overrides.role ?? "USER",
    mfaEnabled: overrides.mfaEnabled ?? false,
    // As the API decides it with MFA_ENFORCE=true (ADR-052).
    mfaRequired: overrides.mfaRequired ?? (overrides.role === "ADMIN" || overrides.role === "AUDITOR"),
    mfaAvailable: overrides.mfaAvailable ?? true,
    locale: overrides.locale ?? null,
  },
  session: {
    id: "00000000-0000-7000-8000-0000000000aa",
    state: overrides.state ?? "ACTIVE",
    idleExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    absoluteExpiresAt: new Date(Date.now() + 7200_000).toISOString(),
  },
  csrfToken: "csrf-token-from-session",
  features: { codeSearch: overrides.codeSearch ?? true },
});
