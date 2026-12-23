import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi } from "@/test-utils";
import { PagesSettings } from "./pages-settings";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const P = "/api/v1/repos/ayse/demo/pages";
const now = new Date().toISOString();
const repo = (extra: object = {}) =>
  ({
    id: "00000000-0000-7000-8000-00000000000a",
    namespace: "ayse",
    namespaceKind: "USER",
    slug: "demo",
    fullName: "ayse/demo",
    description: "",
    defaultBranch: "main",
    isArchived: false,
    isEmpty: false,
    createdAt: now,
    pushedAt: now,
    access: { role: "MAINTAINER", viaSystemRole: false, permissions: ["repository.read", "repository.settings"], overridePermissions: [] },
    cloneUrls: { https: "http://localhost/ayse/demo.git", ssh: null },
    ...extra,
  }) as never;
const build = (id: string, extra: object = {}) => ({
  id: `00000000-0000-7000-8000-0000000000${id}`,
  sha: `${id}${"a".repeat(38)}`,
  source: "branch",
  folder: "docs",
  state: "ready",
  error: null,
  bytes: 2048,
  files: 3,
  live: false,
  createdAt: now,
  finishedAt: now,
  ...extra,
});
const site = (extra: object = {}) => ({
  label: "ayse-demo",
  url: "https://ayse-demo.pages.test/",
  source: "branch",
  branch: "main",
  folder: "docs",
  visibility: "repository",
  spa: false,
  previews: true,
  suspended: null,
  live: build("b1", { live: true }),
  ...extra,
});
const info = (extra: object = {}) => ({ configured: true, site: site(), builds: [build("b1", { live: true }), build("b2")], canManage: true, ...extra });

describe("PagesSettings", () => {
  it("says so when the server has no Pages domain", async () => {
    mockApi({ [`GET ${P}`]: { status: 200, body: { configured: false, site: null, builds: [], canManage: true } } });
    render(<PagesSettings repo={repo()} branches={["main"]} isAdmin={false} />);
    expect(await screen.findByText(/Bu sunucuda Pages yapılandırılmamış/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Pages'i aç" })).toBeNull();
  });

  it("turns Pages on from a branch folder", async () => {
    const calls = mockApi({
      [`GET ${P}`]: { status: 200, body: { configured: true, site: null, builds: [], canManage: true } },
      [`PUT ${P}`]: { status: 200, body: info({ builds: [build("b1", { state: "queued", live: false })], site: site({ live: null }) }) },
    });
    render(<PagesSettings repo={repo()} branches={["main", "gh-docs"]} isAdmin={false} />);
    const form = await screen.findByRole("form", { name: "Pages ayarları" });
    fireEvent.change(within(form).getByLabelText("Klasör"), { target: { value: "/docs" } });
    fireEvent.click(within(form).getByRole("checkbox", { name: /SPA/ }));
    fireEvent.click(within(form).getByRole("button", { name: "Pages'i aç" }));
    expect(await screen.findByText(/Pages açıldı/)).toBeTruthy();
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ source: "branch", branch: "main", folder: "/docs", visibility: "repository", spa: true, previews: true });
    expect(screen.getByText(/İlk yayın hazırlanıyor/)).toBeTruthy();
  });

  it("asks before opening a site to the whole company, and sends nothing when refused", async () => {
    const calls = mockApi({ [`GET ${P}`]: { status: 200, body: info() }, [`PUT ${P}`]: { status: 200, body: info({ site: site({ visibility: "internal" }) }) } });
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    vi.stubGlobal("confirm", confirm);
    render(<PagesSettings repo={repo()} branches={["main"]} isAdmin={false} />);
    const form = await screen.findByRole("form", { name: "Pages ayarları" });
    fireEvent.click(within(form).getByRole("radio", { name: "Şirket geneli" }));
    fireEvent.click(within(form).getByRole("button", { name: "Kaydet" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(0);
    fireEvent.click(within(form).getByRole("button", { name: "Kaydet" }));
    await screen.findByText("Pages ayarları kaydedildi.");
    expect(calls.find((c) => c.method === "PUT")?.body).toMatchObject({ visibility: "internal" });
  });

  it("shows the live site and rolls back to an earlier build", async () => {
    const calls = mockApi({
      [`GET ${P}`]: { status: 200, body: info() },
      [`POST ${P}/builds/${build("b2").id}/activate`]: { status: 200, body: info({ builds: [build("b1"), build("b2", { live: true })] }) },
    });
    vi.stubGlobal("confirm", () => true);
    render(<PagesSettings repo={repo()} branches={["main"]} isAdmin={false} />);
    expect((await screen.findByRole("link", { name: "Siteyi aç ↗" })).getAttribute("href")).toBe("https://ayse-demo.pages.test/");
    const list = screen.getByRole("list", { name: "Son yayınlar" });
    expect(within(list).getAllByText("Yayında")).toHaveLength(1);
    fireEvent.click(within(list).getByRole("button", { name: "Bu sürümü yayınla" }));
    expect(await screen.findByText(/b2aaaaa yayında/)).toBeTruthy();
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/activate"))).toBe(true);
  });

  it("explains API errors in Turkish", async () => {
    mockApi({ [`GET ${P}`]: { status: 200, body: info() }, [`PUT ${P}`]: { status: 409, body: { message: "pages_label_taken" } } });
    render(<PagesSettings repo={repo()} branches={["main"]} isAdmin={false} />);
    const form = await screen.findByRole("form", { name: "Pages ayarları" });
    fireEvent.change(within(form).getByLabelText("Adres etiketi"), { target: { value: "baska" } });
    fireEvent.click(within(form).getByRole("button", { name: "Kaydet" }));
    expect(await screen.findByText("Bu adres başka bir sitede kullanılıyor.")).toBeTruthy();
  });

  it("a reader without settings sees the state but no form; an ADMIN may stop the site with a reason", async () => {
    const calls = mockApi({ [`GET ${P}`]: { status: 200, body: info({ canManage: false }) }, "PUT /api/v1/admin/repos/ayse/demo/pages": { status: 204 } });
    vi.stubGlobal("prompt", () => "Kişisel veri yayında");
    render(<PagesSettings repo={repo()} branches={["main"]} isAdmin />);
    await screen.findByRole("link", { name: "Siteyi aç ↗" });
    expect(screen.queryByRole("form", { name: "Pages ayarları" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Bu sürümü yayınla" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Siteyi durdur" }));
    await screen.findByText("Site durduruldu.");
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ enabled: false, reason: "Kişisel veri yayında" });
  });

  it("shows why a stopped site is stopped; user content stays text", async () => {
    const XSS = '<img src=x onerror="alert(1)">';
    mockApi({ [`GET ${P}`]: { status: 200, body: info({ site: site({ suspended: { at: now, reason: XSS } }) }) } });
    const { container } = render(<PagesSettings repo={repo()} branches={["main"]} isAdmin={false} />);
    expect(await screen.findByText(new RegExp("durduruldu: <img"))).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryByRole("button", { name: "Yeniden yayınla" })).toBeNull();
  });

  it("looks again while a build is in the queue", async () => {
    let n = 0;
    mockApi({
      [`GET ${P}`]: () => ({ status: 200, body: n++ === 0 ? info({ builds: [build("b3", { state: "running" }), build("b1", { live: true })] }) : info() }),
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<PagesSettings repo={repo()} branches={["main"]} isAdmin={false} />);
      expect(await screen.findByText("Hazırlanıyor")).toBeTruthy();
      vi.advanceTimersByTime(3500);
      // The refetch and render may take longer than the default second on a loaded machine.
      await waitFor(() => expect(screen.queryByText("Hazırlanıyor")).toBeNull(), { timeout: 5000 });
    } finally {
      vi.useRealTimers();
    }
  });
});
