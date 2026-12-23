"use client";

import { LOCALES, LOCALE_NAMES, type Locale, type UserPreferences } from "@tayyar/shared";
import { useEffect, useRef } from "react";
import { api } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useLocale, useMessages } from "./index";

/** Saves the choice on the account too, so e-mails and server messages follow it (ADR-084). */
function useChooseLocale() {
  const { setLocale } = useLocale();
  const { state } = useSession();
  const signedIn = state.status === "authenticated" && state.info.session.state === "ACTIVE";
  return (next: Locale) => {
    setLocale(next);
    if (signedIn) void api<UserPreferences>("/api/v1/user/preferences", { method: "PATCH", body: { locale: next } }).catch(() => undefined);
  };
}

/** Language group in the account menu and under the sign-in forms: Türkçe / English, each in its own language. */
export function LanguageSwitch({ compact = false }: { compact?: boolean }) {
  const { locale } = useLocale();
  const m = useMessages();
  const choose = useChooseLocale();
  return (
    <div className={compact ? "flex justify-center" : "px-3 py-2"}>
      {!compact && (
        <p id="language-label" className="mb-1.5 text-xs text-muted">
          {m.language.label}
        </p>
      )}
      <div
        role="group"
        aria-label={compact ? m.language.label : undefined}
        aria-labelledby={compact ? undefined : "language-label"}
        className={`grid gap-0.5 rounded-md border border-line bg-inset p-0.5 ${compact ? "grid-cols-2" : "grid-cols-2"}`}
      >
        {LOCALES.map((l) => {
          const on = l === locale;
          return (
            <button
              key={l}
              type="button"
              lang={l}
              aria-pressed={on}
              onClick={() => !on && choose(l)}
              className={`rounded px-3 py-1 text-xs font-medium ${on ? "bg-canvas text-fg shadow-sm" : "text-muted hover:text-fg"}`}
            >
              {LOCALE_NAMES[l]}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * After sign-in the account's language wins; an account without one takes
 * the language the person is using, so its e-mails are in it too.
 */
export function LocaleSync() {
  const { locale, setLocale } = useLocale();
  const { state } = useSession();
  const done = useRef<string | null>(null);
  const user = state.status === "authenticated" && state.info.session.state === "ACTIVE" ? state.info.user : null;
  useEffect(() => {
    if (!user || done.current === user.id) return;
    done.current = user.id;
    if (user.locale && user.locale !== locale) setLocale(user.locale);
    else if (!user.locale) void api("/api/v1/user/preferences", { method: "PATCH", body: { locale } }).catch(() => undefined);
  }, [user, locale, setLocale]);
  return null;
}
