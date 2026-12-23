import type { Repository } from "@tayyar/shared";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RepoNavProvider, usePublishPageSections, usePublishRepo, type RepoTab } from "@/lib/repo-nav";
import { SessionProvider, useSession } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { AppShell } from "./app-shell";

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), pathname: "/repos" }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => router.pathname }));

beforeEach(() => {
  router.replace.mockReset();
  router.pathname = "/repos";
});
afterEach(cleanup);

const repo = (permissions: string[] = ["repository.read"]) =>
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
    createdAt: new Date().toISOString(),
    access: { role: "OWNER", viaSystemRole: false, permissions, overridePermissions: [] },
    cloneUrls: { https: "http://127.0.0.1:3000/ayse/demo.git", ssh: null },
  }) as unknown as Repository;

/** Stands in for the repository settings page: its sections go under "Ayarlar". */
function SettingsPage({ value }: { value: Repository }) {
  usePublishRepo(value, "settings");
  usePublishPageSections([
    { id: "genel", label: "Genel" },
    { id: "tehlikeli-bolge", label: "Tehlikeli bölge", danger: true },
  ]);
  return <p>ayarlar</p>;
}

/** Stands in for a repository page: publishes its repository like RepoHeader does. */
function RepoPage({ value, active }: { value: Repository; active: RepoTab }) {
  usePublishRepo(value, active);
  return <p>sayfa</p>;
}

const renderAs = (body: object | null, page: React.ReactNode = <p>sayfa</p>) => {
  const calls = mockApi({
    "GET /api/v1/auth/session": body ? { status: 200, body } : { status: 401, body: { message: "authentication_required" } },
    "POST /api/v1/auth/logout": { status: 204 },
    "GET /api/v1/notifications/count": { status: 200, body: { unread: 0 } },
  });
  render(
    <SessionProvider>
      <RepoNavProvider>
        <AppShell>{page}</AppShell>
      </RepoNavProvider>
    </SessionProvider>,
  );
  return calls;
};
const links = (nav: HTMLElement) => within(nav).getAllByRole("link").map((a) => a.textContent);
const current = (nav: HTMLElement) => [...nav.querySelectorAll("a[aria-current=page]")].map((a) => a.textContent);

/** App frame (ADR-045 §1–3): what each role sees; the API enforces the same rules. */
describe("AppShell", () => {
  it("anonymous: only the brand and a sign-in link, no menu", async () => {
    renderAs(null);
    expect((await screen.findByRole("link", { name: "Giriş" })).getAttribute("href")).toBe("/login");
    expect(screen.queryByRole("navigation", { name: "Ana menü" })).toBeNull();
    expect(screen.queryByLabelText("Hesap menüsü")).toBeNull();
    expect(screen.queryByLabelText("Oluştur")).toBeNull();
    expect(screen.getByText("sayfa")).toBeTruthy();
  });

  it("USER: sections without administration, create menu without projects", async () => {
    renderAs(sessionInfo({ role: "USER" }));
    await screen.findByLabelText("Hesap menüsü");
    expect(links(screen.getByRole("navigation", { name: "Ana menü" }))).toEqual(["Ana sayfa", "Repolar", "Projeler", "Yardım"]);
    const create = screen.getByLabelText("Oluştur").parentElement!;
    expect(within(create).getByRole("link", { name: "Yeni repo", hidden: true }).getAttribute("href")).toBe("/repos/new");
    expect(within(create).queryByRole("link", { name: "Yeni proje", hidden: true })).toBeNull();
    const account = screen.getByLabelText("Hesap menüsü").parentElement!;
    expect(within(account).queryByRole("link", { name: "Kullanıcılar", hidden: true })).toBeNull();
    expect(within(account).getByText("ayse")).toBeTruthy();
    expect(within(account).getByRole("link", { name: "Profilim", hidden: true }).getAttribute("href")).toBe("/ayse");
  });

  it("code search box in the top bar, unless the installation switched code search off", async () => {
    renderAs(sessionInfo());
    expect(await screen.findByRole("combobox", { name: "Kod ara" })).toBeTruthy();
    cleanup();
    renderAs(sessionInfo({ codeSearch: false }));
    await screen.findByLabelText("Hesap menüsü");
    expect(screen.queryByRole("combobox", { name: "Kod ara" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Kod ara" })).toBeNull();
  });

  it("PROJECT_MANAGER: may create projects", async () => {
    renderAs(sessionInfo({ role: "PROJECT_MANAGER" }));
    await screen.findByLabelText("Oluştur");
    expect(screen.getByRole("link", { name: "Yeni proje", hidden: true }).getAttribute("href")).toBe("/projects/new");
    expect(screen.queryByRole("link", { name: "Yönetim" })).toBeNull();
  });

  it("ADMIN: administration section and admin links in the account menu", async () => {
    router.pathname = "/admin/users";
    renderAs(sessionInfo({ role: "ADMIN" }));
    await screen.findByLabelText("Hesap menüsü");
    const nav = screen.getByRole("navigation", { name: "Ana menü" });
    expect(links(nav)).toEqual(["Ana sayfa", "Repolar", "Projeler", "Yönetim", "Yardım"]);
    expect(current(nav)).toEqual(["Yönetim"]);
    const account = screen.getByLabelText("Hesap menüsü").parentElement!;
    expect(within(account).getByRole("link", { name: "Kullanıcılar", hidden: true }).getAttribute("href")).toBe("/admin/users");
    expect(within(account).getByRole("link", { name: "Silinen repolar", hidden: true }).getAttribute("href")).toBe("/admin/repos");
    expect(within(account).getByRole("link", { name: "Denetim kayıtları", hidden: true }).getAttribute("href")).toBe("/admin/audit");
    expect(within(account).getByRole("link", { name: "Genel bakış", hidden: true }).getAttribute("href")).toBe("/admin");
    expect(within(account).getByRole("link", { name: "Bakım", hidden: true }).getAttribute("href")).toBe("/admin/maintenance");
    expect(screen.getByRole("link", { name: "Yönetim" }).getAttribute("href")).toBe("/admin");
  });

  it("AUDITOR: administration opens the overview; read-only sections only", async () => {
    router.pathname = "/admin/audit";
    renderAs(sessionInfo({ role: "AUDITOR" }));
    await screen.findByLabelText("Hesap menüsü");
    const nav = screen.getByRole("navigation", { name: "Ana menü" });
    expect(screen.getByRole("link", { name: "Yönetim" }).getAttribute("href")).toBe("/admin");
    expect(current(nav)).toEqual(["Yönetim"]);
    const account = screen.getByLabelText("Hesap menüsü").parentElement!;
    expect(within(account).getByRole("link", { name: "Denetim kayıtları", hidden: true }).getAttribute("href")).toBe("/admin/audit");
    expect(within(account).getByRole("link", { name: "Bakım", hidden: true }).getAttribute("href")).toBe("/admin/maintenance");
    expect(within(account).getByRole("link", { name: "Projeler", hidden: true }).getAttribute("href")).toBe("/admin/projects");
    expect(within(account).queryByRole("link", { name: "Kullanıcılar", hidden: true })).toBeNull();
    expect(within(account).queryByRole("link", { name: "Silinen repolar", hidden: true })).toBeNull();
  });

  it("marks the current section; the home page only on /", async () => {
    router.pathname = "/projects/odeme";
    renderAs(sessionInfo({ role: "USER" }));
    await screen.findByLabelText("Hesap menüsü");
    expect(current(screen.getByRole("navigation", { name: "Ana menü" }))).toEqual(["Projeler"]);
    cleanup();
    router.pathname = "/";
    renderAs(sessionInfo({ role: "USER" }));
    await screen.findByLabelText("Hesap menüsü");
    expect(current(screen.getByRole("navigation", { name: "Ana menü" }))).toEqual(["Ana sayfa"]);
  });

  it("inside a repository the menu lists its sections and marks the open one; settings only for managers", async () => {
    router.pathname = "/ayse/demo/pulls";
    renderAs(sessionInfo({ role: "USER" }), <RepoPage value={repo()} active="pulls" />);
    const nav = await screen.findByRole("navigation", { name: "Bu repo" });
    // ADR-062: commits, branches and compare are reached from the code page; the menu marks "Kod" for them.
    expect(links(nav)).toEqual(["demo", "Kod", "Issue'lar", "Pull request'ler", "CI", "Sürümler", "Güvenlik"]);
    expect(within(nav).getByRole("link", { name: "Issue'lar" }).getAttribute("href")).toBe("/ayse/demo/issues");
    expect(current(nav)).toEqual(["Pull request'ler"]);
    cleanup();
    router.pathname = "/ayse/demo/commits";
    renderAs(sessionInfo({ role: "USER" }), <RepoPage value={repo()} active="commits" />);
    expect(current(await screen.findByRole("navigation", { name: "Bu repo" }))).toEqual(["Kod"]);
    cleanup();
    renderAs(sessionInfo({ role: "USER" }), <RepoPage value={{ ...repo(["repository.read", "repository.settings"]), openIssues: 3 }} active="settings" />);
    const managed = await screen.findByRole("navigation", { name: "Bu repo" });
    // ADR-058 §12: the open issue count next to the item, read as "3 açık".
    expect(within(managed).getByRole("link", { name: "Issue'lar, 3 açık" })).toBeTruthy();
    expect(current(managed)).toEqual(["Ayarlar"]);
    expect(within(managed).getByRole("link", { name: "Ayarlar" }).getAttribute("href")).toBe("/ayse/demo/settings");
  });

  it("ADR-055 §2: administration pages are listed in the left menu, the bar names the open one", async () => {
    router.pathname = "/admin/users";
    renderAs(sessionInfo({ role: "ADMIN" }));
    const group = await screen.findByRole("navigation", { name: "Yönetim" });
    expect(links(group)).toEqual(["Genel bakış", "Kullanıcılar", "Projeler", "Bakım", "CI", "Silinen repolar", "Denetim kayıtları"]);
    expect(current(group)).toEqual(["Kullanıcılar"]);
    expect(screen.getByRole("banner").textContent).toContain("Yönetim / Kullanıcılar");
    cleanup();
    router.pathname = "/admin";
    renderAs(sessionInfo({ role: "AUDITOR" }));
    const auditor = await screen.findByRole("navigation", { name: "Yönetim" });
    expect(links(auditor)).toEqual(["Genel bakış", "Projeler", "Bakım", "CI", "Denetim kayıtları"]);
    expect(current(auditor)).toEqual(["Genel bakış"]);
  });

  it("ADR-055 §2: account settings pages are listed in the left menu; no group elsewhere", async () => {
    router.pathname = "/settings/ssh-keys";
    renderAs(sessionInfo({ role: "USER" }));
    const group = await screen.findByRole("navigation", { name: "Hesap ayarları" });
    expect(links(group)).toEqual(["Güvenlik", "SSH anahtarları", "Bildirimler"]);
    expect(current(group)).toEqual(["SSH anahtarları"]);
    cleanup();
    router.pathname = "/repos";
    renderAs(sessionInfo({ role: "ADMIN" }));
    await screen.findByLabelText("Hesap menüsü");
    expect(screen.queryByRole("navigation", { name: "Hesap ayarları" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Yönetim" })).toBeNull();
  });

  it("ADR-055 §2: the repository settings sections appear under Ayarlar as links to the page parts", async () => {
    router.pathname = "/ayse/demo/settings";
    renderAs(sessionInfo({ role: "USER" }), <SettingsPage value={repo(["repository.read", "repository.settings"])} />);
    const parts = await screen.findByRole("list", { name: "Bu sayfa" });
    const anchors = within(parts).getAllByRole("link");
    expect(anchors.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Genel", "#genel"],
      ["Tehlikeli bölge", "#tehlikeli-bolge"],
    ]);
    expect(anchors[0]!.getAttribute("aria-current")).toBe("location");
  });

  it("the sign-in page has no extra sign-in link", async () => {
    router.pathname = "/login";
    renderAs(null);
    await waitFor(() => expect(screen.getByText("sayfa")).toBeTruthy());
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole("link", { name: "Giriş" })).toBeNull();
  });

  it("outside the repository's URL the repository section is gone", async () => {
    router.pathname = "/repos";
    renderAs(sessionInfo({ role: "USER" }), <RepoPage value={repo()} active="code" />);
    await screen.findByLabelText("Hesap menüsü");
    expect(screen.queryByRole("navigation", { name: "Bu repo" })).toBeNull();
  });

  it("narrow screens: the menu button opens a drawer; Escape and a link close it", async () => {
    renderAs(sessionInfo({ role: "USER" }));
    await screen.findByLabelText("Hesap menüsü");
    const open = screen.getByRole("button", { name: "Menüyü aç" });
    expect(open.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(open);
    const drawer = screen.getByRole("dialog", { name: "Menü" });
    expect(open.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(within(drawer).getByRole("button", { name: "Menüyü kapat" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(open);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("link", { name: "Projeler" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("theme choice in the account menu: applied at once, remembered in a cookie, Sistem clears both", async () => {
    renderAs(sessionInfo({ role: "USER" }));
    const account = (await screen.findByLabelText("Hesap menüsü")).parentElement!;
    const group = within(account).getByRole("group", { name: "Tema", hidden: true });
    const option = (name: string) => within(group).getByRole("button", { name, hidden: true });
    expect(option("Sistem").getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(option("Koyu"));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.cookie).toContain("tayyar_theme=dark");
    await waitFor(() => expect(option("Koyu").getAttribute("aria-pressed")).toBe("true"));
    expect(option("Sistem").getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(option("Açık"));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.cookie).toContain("tayyar_theme=light");

    fireEvent.click(option("Sistem"));
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(document.cookie).not.toContain("tayyar_theme");
    await waitFor(() => expect(option("Sistem").getAttribute("aria-pressed")).toBe("true"));
  });

  it("sign out calls the API and goes to the login page", async () => {
    const calls = renderAs(sessionInfo({ role: "USER" }));
    await screen.findByLabelText("Hesap menüsü");
    fireEvent.click(screen.getByRole("button", { name: "Çıkış", hidden: true }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/login"));
    expect(calls.some((c) => c.method === "POST" && c.url === "/api/v1/auth/logout")).toBe(true);
  });

  it("finishing MFA adds the menus without remounting the page (its state survives)", async () => {
    let state = "MFA_ENROLLMENT";
    mockApi({
      "GET /api/v1/auth/session": () => ({ status: 200, body: sessionInfo({ role: "ADMIN", state }) }),
      "GET /api/v1/notifications/count": { status: 200, body: { unread: 0 } },
    });
    function Page() {
      const { refresh } = useSession();
      const [codes, setCodes] = useState<string | null>(null);
      return (
        <button
          type="button"
          onClick={() => {
            setCodes("kurtarma-kodlari");
            state = "ACTIVE";
            void refresh();
          }}
        >
          {codes ?? "Etkinleştir"}
        </button>
      );
    }
    render(
      <SessionProvider>
        <RepoNavProvider>
          <AppShell>
            <Page />
          </AppShell>
        </RepoNavProvider>
      </SessionProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Etkinleştir" }));
    await screen.findByLabelText("Hesap menüsü");
    expect(screen.getByRole("button", { name: "kurtarma-kodlari" })).toBeTruthy();
  });

  it("a session waiting for MFA gets no menus, only sign out", async () => {
    renderAs(sessionInfo({ role: "ADMIN", state: "MFA_ENROLLMENT" }));
    expect(await screen.findByRole("button", { name: "Çıkış" })).toBeTruthy();
    expect(screen.queryByLabelText("Hesap menüsü")).toBeNull();
    expect(screen.queryByLabelText("Oluştur")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Ana menü" })).toBeNull();
  });
});
