import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LOCALE_COOKIE } from "@tayyar/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LoginForm } from "@/app/login/login-form";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { DICTIONARIES } from "./dictionaries";
import { LocaleProvider, currentLocale, localeCookie } from "./index";
import { LanguageSwitch, LocaleSync } from "./language-switch";
import { en } from "./messages/en";
import { tr } from "./messages/tr";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }), usePathname: () => "/login" }));

afterEach(() => {
  cleanup();
  document.cookie = `${LOCALE_COOKIE}=; Max-Age=0; Path=/`;
});

type Tree = { [key: string]: string | ((...args: never[]) => string) | Tree };

/** Every leaf of a dictionary as path → value. */
function leaves(tree: Tree, prefix = ""): [string, Tree[string]][] {
  return Object.entries(tree).flatMap(([k, v]) => (typeof v === "object" ? leaves(v, `${prefix}${k}.`) : [[`${prefix}${k}`, v] as [string, Tree[string]]]));
}

describe("dictionaries (ADR-084)", () => {
  it("every language has every text of the Turkish one, with the same kind (text or function)", () => {
    const reference = leaves(tr as unknown as Tree);
    for (const [name, dict] of Object.entries(DICTIONARIES)) {
      const mine = new Map(leaves(dict as unknown as Tree));
      for (const [path, value] of reference) {
        expect(mine.has(path), `${name}: ${path} missing`).toBe(true);
        expect(typeof mine.get(path), `${name}: ${path}`).toBe(typeof value);
      }
      expect(mine.size, `${name} has extra texts`).toBe(reference.length);
    }
  });

  it("no text is empty, and the English one has no Turkish letters left in it", () => {
    for (const [path, value] of leaves(en as unknown as Tree)) {
      const text = typeof value === "function" ? (value as unknown as (...a: unknown[]) => string)(2, "x") : String(value);
      expect(text.trim(), path).not.toBe("");
      expect(text, path).not.toMatch(/[çğıöşüÇĞİÖŞÜ]/);
    }
    for (const [path, value] of leaves(tr as unknown as Tree)) {
      const text = typeof value === "function" ? (value as unknown as (...a: unknown[]) => string)(2, "x") : String(value);
      expect(text.trim(), path).not.toBe("");
    }
  });

  it("the cookie keeps the choice for a year, Secure on HTTPS", () => {
    expect(localeCookie("en", true)).toBe(`${LOCALE_COOKIE}=en; Max-Age=31536000; Path=/; SameSite=Lax; Secure`);
    expect(localeCookie("tr", false)).not.toContain("Secure");
  });
});

describe("language switch", () => {
  const signedOut = () => mockApi({ "GET /api/v1/auth/session": { status: 401, body: { message: "authentication_required" } }, "GET /api/v1/auth/features": { status: 200, body: { passwordResetByEmail: true } } });

  it("switches the sign-in form at once, remembers it in the cookie and on <html lang>", async () => {
    signedOut();
    render(
      <LocaleProvider initial="tr">
        <SessionProvider>
          <LoginForm />
          <LanguageSwitch compact />
        </SessionProvider>
      </LocaleProvider>,
    );
    expect(await screen.findByRole("button", { name: "Giriş yap" })).toBeTruthy();
    expect(screen.getByLabelText("Kullanıcı adı veya e-posta")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "English" }));
    expect(await screen.findByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(screen.getByLabelText("Username or email")).toBeTruthy();
    expect(screen.getByRole("button", { name: "English" }).getAttribute("aria-pressed")).toBe("true");
    expect(document.cookie).toContain(`${LOCALE_COOKIE}=en`);
    expect(document.documentElement.lang).toBe("en");
    expect(currentLocale()).toBe("en");
  });

  it("signed in, the choice is saved on the account", async () => {
    const calls = mockApi({ "GET /api/v1/auth/session": { status: 200, body: sessionInfo({ locale: "tr" }) }, "PATCH /api/v1/user/preferences": { status: 200, body: {} } });
    render(
      <LocaleProvider initial="tr">
        <SessionProvider>
          <LanguageSwitch />
        </SessionProvider>
      </LocaleProvider>,
    );
    await waitFor(() => expect(calls.some((c) => c.url === "/api/v1/auth/session")).toBe(true));
    await new Promise((r) => setTimeout(r, 0));
    fireEvent.click(screen.getByRole("button", { name: "English" }));
    await waitFor(() => expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ locale: "en" }));
    expect(screen.getByText("Language")).toBeTruthy();
  });
});

describe("account language after sign-in", () => {
  it("the account's language wins over the browser's", async () => {
    mockApi({ "GET /api/v1/auth/session": { status: 200, body: sessionInfo({ locale: "en" }) } });
    render(
      <LocaleProvider initial="tr">
        <SessionProvider>
          <LocaleSync />
          <LanguageSwitch />
        </SessionProvider>
      </LocaleProvider>,
    );
    expect(await screen.findByText("Language")).toBeTruthy();
    expect(document.cookie).toContain(`${LOCALE_COOKIE}=en`);
  });

  it("an account without one takes the language in use", async () => {
    const calls = mockApi({ "GET /api/v1/auth/session": { status: 200, body: sessionInfo({ locale: null }) }, "PATCH /api/v1/user/preferences": { status: 200, body: {} } });
    render(
      <LocaleProvider initial="en">
        <SessionProvider>
          <LocaleSync />
        </SessionProvider>
      </LocaleProvider>,
    );
    await waitFor(() => expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ locale: "en" }));
  });
});
