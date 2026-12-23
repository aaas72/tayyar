import { describe, expect, it } from "vitest";
import { THEME_COOKIE, themeAttribute, themeCookie } from "./theme";

/** ADR-046 §2–3: what the cookie may hold and how it is written. */
describe("theme cookie", () => {
  it("only light and dark reach <html data-theme>; anything else follows the system", () => {
    expect(themeAttribute("light")).toBe("light");
    expect(themeAttribute("dark")).toBe("dark");
    for (const v of [undefined, "", "system", "DARK", 'dark" onload="x', "dark; x"]) expect(themeAttribute(v)).toBeUndefined();
  });

  it("a choice is kept for a year on the whole site; Secure only over HTTPS", () => {
    expect(themeCookie("dark", false)).toBe(`${THEME_COOKIE}=dark; Max-Age=31536000; Path=/; SameSite=Lax`);
    expect(themeCookie("light", true)).toBe(`${THEME_COOKIE}=light; Max-Age=31536000; Path=/; SameSite=Lax; Secure`);
  });

  it('"Sistem" deletes the cookie', () => {
    expect(themeCookie("system", false)).toBe(`${THEME_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax`);
  });
});
