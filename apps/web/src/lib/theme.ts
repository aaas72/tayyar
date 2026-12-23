/** Theme choice (ADR-046): a cookie the root layout reads on every request. */
export const THEME_COOKIE = "tayyar_theme";

export type ThemeChoice = "system" | "light" | "dark";

/** The value for <html data-theme>: only "light" or "dark", anything else means "follow the system". */
export function themeAttribute(cookie: string | undefined): "light" | "dark" | undefined {
  return cookie === "light" || cookie === "dark" ? cookie : undefined;
}

/** The Set-Cookie text for a choice; "system" deletes the cookie. */
export function themeCookie(choice: ThemeChoice, secure: boolean): string {
  const attrs = `Path=/; SameSite=Lax${secure ? "; Secure" : ""}`;
  return choice === "system" ? `${THEME_COOKIE}=; Max-Age=0; ${attrs}` : `${THEME_COOKIE}=${choice}; Max-Age=31536000; ${attrs}`;
}
