"use client";

import { useSyncExternalStore } from "react";
import { useMessages } from "@/i18n";
import { themeAttribute, themeCookie, type ThemeChoice } from "@/lib/theme";

const OPTIONS: ThemeChoice[] = ["system", "light", "dark"];

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}
const current = (): ThemeChoice => themeAttribute(document.documentElement.dataset.theme) ?? "system";

/** Sets the choice at once (no reload) and remembers it for the next request. */
export function chooseTheme(choice: ThemeChoice) {
  document.cookie = themeCookie(choice, window.location.protocol === "https:");
  if (choice === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = choice;
}

/** Theme group in the account menu (ADR-046 §1): system / light / dark. */
export function ThemeSwitch() {
  const theme = useSyncExternalStore(subscribe, current, () => "system" as ThemeChoice);
  const m = useMessages();
  return (
    <div className="px-3 py-2">
      <p id="theme-label" className="mb-1.5 text-xs text-muted">
        {m.theme.label}
      </p>
      <div role="group" aria-labelledby="theme-label" className="grid grid-cols-3 gap-0.5 rounded-md border border-line bg-inset p-0.5">
        {OPTIONS.map((o) => {
          const on = o === theme;
          return (
            <button
              key={o}
              type="button"
              value={o}
              aria-pressed={on}
              onClick={() => chooseTheme(o)}
              className={`rounded px-2 py-1 text-xs font-medium ${on ? "bg-canvas text-fg shadow-sm" : "text-muted hover:text-fg"}`}
            >
              {m.theme[o]}
            </button>
          );
        })}
      </div>
    </div>
  );
}
