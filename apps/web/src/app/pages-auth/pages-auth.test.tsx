import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/lib/session";
import { LocaleProvider } from "@/i18n";
import { syncCurrentLocale } from "@/i18n/dictionaries";
import { mockApi, sessionInfo } from "@/test-utils";
import { PagesAuth } from "./pages-auth";

const nav = vi.hoisted(() => ({ router: { replace: vi.fn(), push: vi.fn() }, search: new URLSearchParams() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav.router, usePathname: () => "/pages-auth", useSearchParams: () => nav.search }));

const replace = vi.fn();
beforeEach(() => {
  nav.router.replace.mockReset();
  nav.search = new URLSearchParams("site=ayse-demo&path=%2Fdocs%2F");
  replace.mockReset();
  vi.stubGlobal("location", { ...window.location, replace });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const session = { status: 200, body: sessionInfo() };
const show = () => render(<SessionProvider><PagesAuth /></SessionProvider>);

describe("PagesAuth", () => {
  it("asks for a one-time code and goes to the site with it", async () => {
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      "POST /api/v1/pages-auth": { status: 200, body: { url: "https://ayse-demo.pages.test/__tayyar/callback?code=abc" } },
    });
    show();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("https://ayse-demo.pages.test/__tayyar/callback?code=abc"));
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ site: "ayse-demo", path: "/docs/" });
  });

  it("sends a signed-out user to the login and back here", async () => {
    mockApi({ "GET /api/v1/auth/session": { status: 401, body: { message: "authentication_required" } } });
    show();
    await waitFor(() => expect(nav.router.replace).toHaveBeenCalledWith(`/login?next=${encodeURIComponent("/pages-auth?site=ayse-demo&path=%2Fdocs%2F")}`));
  });

  it("gives one answer for a missing site and one the user may not see (no way to confirm a private repository)", async () => {
    mockApi({ "GET /api/v1/auth/session": session, "POST /api/v1/pages-auth": { status: 404, body: { message: "pages_site_not_found" } } });
    show();
    expect(await screen.findByRole("heading", { name: "Site bulunamadı" })).toBeTruthy();
    expect(screen.getByText("Site bulunamadı, yayında değil ya da görme yetkiniz yok.")).toBeTruthy();
    expect(replace).not.toHaveBeenCalled();
  });

  it("refuses a broken link without calling the API", async () => {
    nav.search = new URLSearchParams("site=Bad_Label!");
    const calls = mockApi({ "GET /api/v1/auth/session": session });
    show();
    expect(await screen.findByRole("heading", { name: "Geçersiz bağlantı" })).toBeTruthy();
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });
});

describe("PagesAuth in English (ADR-084)", () => {
  afterEach(() => syncCurrentLocale("tr"));
  const english = () =>
    render(
      <LocaleProvider initial="en">
        <SessionProvider>
          <PagesAuth />
        </SessionProvider>
      </LocaleProvider>,
    );

  it("an unreadable link says so in English", async () => {
    nav.search = new URLSearchParams("path=%2F");
    mockApi({ "GET /api/v1/auth/session": session });
    english();
    expect(await screen.findByRole("heading", { name: "Invalid link" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to the home page" }).getAttribute("href")).toBe("/");
  });

  it("an unknown site gets the English heading", async () => {
    mockApi({ "GET /api/v1/auth/session": session, "POST /api/v1/pages-auth": { status: 404, body: { message: "site_not_found" } } });
    english();
    expect(await screen.findByRole("heading", { name: "Site not found" })).toBeTruthy();
  });
});
