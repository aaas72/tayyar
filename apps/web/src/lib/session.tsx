"use client";

import { AUTH_PATHS, type SessionInfo } from "@tayyar/shared";
import { usePathname, useRouter } from "next/navigation";
import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ApiError, api, setCsrfToken } from "./api";

export type SessionState =
  | { status: "loading" }
  | { status: "anonymous" }
  | { status: "authenticated"; info: SessionInfo };

interface SessionContextValue {
  state: SessionState;
  /** Re-reads the session (after login, MFA, password change: new CSRF token). */
  refresh(): Promise<SessionState>;
  logout(): Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export async function loadSession(): Promise<SessionState> {
  try {
    const info = await api<SessionInfo>(AUTH_PATHS.session);
    setCsrfToken(info.csrfToken);
    return { status: "authenticated", info };
  } catch (error) {
    setCsrfToken(null);
    if (error instanceof ApiError && error.status === 401) return { status: "anonymous" };
    throw error;
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ status: "loading" });

  const refresh = useCallback(async () => {
    const next = await loadSession().catch((): SessionState => ({ status: "anonymous" }));
    setState(next);
    return next;
  }, []);

  const logout = useCallback(async () => {
    await api(AUTH_PATHS.logout, { method: "POST" }).catch(() => undefined);
    setCsrfToken(null);
    setState({ status: "anonymous" });
  }, []);

  useEffect(() => {
    let active = true;
    loadSession()
      .catch((): SessionState => ({ status: "anonymous" }))
      .then((next) => {
        if (active) setState(next);
      });
    return () => {
      active = false;
    };
  }, []);

  const value = useMemo(() => ({ state, refresh, logout }), [state, refresh, logout]);
  return <SessionContext value={value}>{children}</SessionContext>;
}

export function useSession(): SessionContextValue {
  const ctx = use(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside SessionProvider");
  return ctx;
}

/**
 * UX only: sends the user where their session state allows them to be.
 * Every permission is enforced again by the API.
 */
export function useRequireSession(options: { allowEnrollment?: boolean; roles?: SessionInfo["user"]["systemRole"][] } = {}) {
  const { state } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const { allowEnrollment = false, roles } = options;

  useEffect(() => {
    if (state.status === "anonymous") {
      router.replace(`/login?next=${encodeURIComponent(pathname)}`);
    } else if (state.status === "authenticated") {
      const { session, user } = state.info;
      if (session.state === "MFA_PENDING") router.replace("/login/mfa");
      else if (session.state === "MFA_ENROLLMENT" && !allowEnrollment) router.replace("/mfa-setup");
      else if (roles && !roles.includes(user.systemRole)) router.replace("/");
    }
  }, [state, router, pathname, allowEnrollment, roles]);

  if (state.status !== "authenticated") return null;
  const { session, user } = state.info;
  if (session.state === "MFA_PENDING") return null;
  if (session.state === "MFA_ENROLLMENT" && !allowEnrollment) return null;
  if (roles && !roles.includes(user.systemRole)) return null;
  return state.info;
}
