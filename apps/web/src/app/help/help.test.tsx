import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ciSuggestedConfig } from "@tayyar/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "@/i18n";
import { syncCurrentLocale } from "@/i18n/dictionaries";
import { GUIDES, HELP, QUICK_START } from "@/lib/help";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { HelpView } from "./help-view";

const nav = vi.hoisted(() => ({ router: { replace: vi.fn(), push: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => nav.router, usePathname: () => "/help", useSearchParams: () => new URLSearchParams() }));

afterEach(() => {
  window.location.hash = "";
  syncCurrentLocale("tr");
  cleanup();
  vi.restoreAllMocks();
  nav.router.replace.mockReset();
});

const show = async () => {
  mockApi({ "GET /api/v1/auth/session": { status: 200, body: sessionInfo() } });
  render(
    <SessionProvider>
      <HelpView />
    </SessionProvider>,
  );
  return screen.findByRole("heading", { level: 1, name: "Yardım" });
};

/** Opens a topic the way a link does: the address changes, the page does not reload. */
const open = (id: string) =>
  act(() => {
    window.location.hash = id;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });

describe("help page", () => {
  it("starts with the quick start and lists every topic with its summary", async () => {
    await show();
    const toc = screen.getByRole("navigation", { name: "Konular" });
    const sections = HELP.flatMap((g) => g.sections);
    expect(new Set(sections.map((s) => s.id)).size).toBe(sections.length);
    for (const s of sections) {
      expect(within(toc).getByRole("link", { name: s.title }).getAttribute("href")).toBe(`#${s.id}`);
      expect(s.summary.length).toBeGreaterThan(10);
      expect(screen.getAllByText(s.summary).length).toBeGreaterThan(0);
    }
    const steps = within(screen.getByRole("region", { name: "Hızlı başlangıç" })).getAllByRole("link");
    expect(steps.map((a) => a.getAttribute("href"))).toEqual(QUICK_START.map((q) => `#${q.id}`));
    for (const q of QUICK_START) expect(sections.some((s) => s.id === q.id)).toBe(true);
    // no topic is open yet
    expect(screen.queryByRole("article")).toBeNull();
  });

  it("shows one topic at a time, with links to the previous and the next one", async () => {
    await show();
    open("baglan");
    const article = screen.getByRole("article");
    expect(within(article).getByRole("heading", { level: 2, name: "Bilgisayarını bağla" })).toBeTruthy();
    expect(article.textContent).toContain("✓ Bağlandı");
    expect(article.textContent).toContain("Git Bash");
    expect(article.textContent).not.toContain("ssh-keygen");
    const around = within(screen.getByRole("navigation", { name: "Önceki ve sonraki konu" })).getAllByRole("link");
    expect(around.map((a) => a.getAttribute("href"))).toEqual(["#giris", "#erisim"]);
    expect(within(screen.getByRole("navigation", { name: "Konular" })).getByRole("link", { name: "Bilgisayarını bağla" }).getAttribute("aria-current")).toBe("page");

    open("erisim");
    expect(screen.getByRole("article").textContent).toContain("ssh-keygen");
    // an unknown address goes back to the first page
    open("yok");
    expect(screen.queryByRole("article")).toBeNull();
    expect(screen.getByRole("region", { name: "Hızlı başlangıç" })).toBeTruthy();
  });

  it("writes the commands with this server's address and the person's username", async () => {
    await show();
    open("git");
    expect(screen.getByRole("article").textContent).toContain(`git clone ${window.location.origin}/ayse/ornek.git`);
    open("erisim");
    expect(screen.getByRole("article").textContent).toContain("kullanıcı adınızı (ayse)");
  });

  it("shows the CI file the product suggests, so the guide cannot drift from it", async () => {
    await show();
    open("ci");
    expect(screen.getByRole("article").querySelector("pre")!.textContent).toBe(`${ciSuggestedConfig("tr").trimEnd()}\n`);
  });

  it("searches the topics by their text, Turkish letters included", async () => {
    await show();
    const box = screen.getByRole("searchbox", { name: "Yardımda ara" });
    fireEvent.change(box, { target: { value: "CODEOWNERS" } });
    const results = screen.getByRole("region", { name: "Arama sonuçları" });
    expect(within(results).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["#koruma"]);
    const toc = screen.getByRole("navigation", { name: "Konular" });
    expect(within(toc).queryByRole("link", { name: "İlk giriş ve parola" })).toBeNull();
    fireEvent.change(box, { target: { value: "ISSUE" } }); // "I" must find "ı"-free "issue" too
    expect(within(screen.getByRole("region", { name: "Arama sonuçları" })).getAllByRole("link").length).toBeGreaterThan(0);
    fireEvent.change(box, { target: { value: "zzzyok" } });
    expect(screen.getByRole("region", { name: "Arama sonuçları" }).textContent).toContain("0 konu");
    fireEvent.change(box, { target: { value: "" } });
    expect(screen.getByRole("region", { name: "Hızlı başlangıç" })).toBeTruthy();
  });

  it("links inside the guide stay on the page or in the app", () => {
    const context = { origin: "https://git.example.com", username: "ayse" };
    const ids = new Set(HELP.flatMap((g) => g.sections.map((s) => s.id)));
    let count = 0;
    for (const s of HELP.flatMap((g) => g.sections)) {
      for (const [, href] of s.body(context).matchAll(/\]\(([^)]+)\)/g)) {
        count += 1;
        expect(href).toMatch(/^(#[a-z]+|\/settings\/[a-z-]+(#[a-z]+)?)$/);
        if (href!.startsWith("#")) expect(ids.has(href!.slice(1))).toBe(true);
      }
    }
    expect(count).toBeGreaterThan(10);
  });

  it("asks anonymous visitors to sign in", async () => {
    mockApi({ "GET /api/v1/auth/session": { status: 401, body: { error: "unauthenticated" } } });
    render(
      <SessionProvider>
        <HelpView />
      </SessionProvider>,
    );
    await vi.waitFor(() => expect(nav.router.replace).toHaveBeenCalledWith("/login?next=%2Fhelp"));
    expect(screen.queryByRole("heading", { name: "Yardım" })).toBeNull();
  });
});

describe("help page in English", () => {
  const EN = GUIDES.en;
  const showEn = async () => {
    mockApi({ "GET /api/v1/auth/session": { status: 200, body: sessionInfo() } });
    render(
      <LocaleProvider initial="en">
        <SessionProvider>
          <HelpView />
        </SessionProvider>
      </LocaleProvider>,
    );
    return screen.findByRole("heading", { level: 1, name: "Help" });
  };
  const ids = (groups: typeof HELP) => groups.map((g) => g.sections.map((s) => s.id));

  it("has the same groups, topics, anchors and quick start as the Turkish guide", () => {
    expect(ids(EN.groups)).toEqual(ids(HELP));
    expect(EN.quickStart.map((q) => q.id)).toEqual(QUICK_START.map((q) => q.id));
  });

  it("starts with the English quick start and topic titles", async () => {
    await showEn();
    const steps = within(screen.getByRole("region", { name: "Quick start" })).getAllByRole("link");
    expect(steps.map((a) => a.textContent)).toEqual(EN.quickStart.map((q, i) => `${i + 1}${q.title}${q.text}`));
    expect(steps[1]!.textContent).toContain("Connect your computer");
    const toc = screen.getByRole("navigation", { name: "Topics" });
    for (const s of EN.groups.flatMap((g) => g.sections)) expect(within(toc).getByRole("link", { name: s.title }).getAttribute("href")).toBe(`#${s.id}`);
    expect(within(toc).getByRole("link", { name: "Pull requests and reviews" })).toBeTruthy();
    expect(screen.queryByText("Hızlı başlangıç")).toBeNull();
  });

  it("opens a topic in English with the same anchors, address and username", async () => {
    await showEn();
    open("baglan");
    const article = screen.getByRole("article");
    expect(within(article).getByRole("heading", { level: 2, name: "Connect your computer" })).toBeTruthy();
    expect(article.textContent).toContain("Git Bash");
    expect(article.textContent).toContain("Security settings");
    const around = within(screen.getByRole("navigation", { name: "Previous and next topic" })).getAllByRole("link");
    expect(around.map((a) => a.getAttribute("href"))).toEqual(["#giris", "#erisim"]);
    expect(around[0]!.textContent).toContain("Previous");
    open("git");
    expect(screen.getByRole("article").textContent).toContain(`git clone ${window.location.origin}/ayse/example.git`);
    open("erisim");
    expect(screen.getByRole("article").textContent).toContain("your username (ayse)");
    open("ci");
    // the English guide shows the English file the CI section offers in English
    expect(screen.getByRole("article").querySelector("pre")!.textContent).toBe(`${ciSuggestedConfig("en").trimEnd()}\n`);
    expect(screen.getByRole("article").querySelector("pre")!.textContent).toContain("Install dependencies");
  });

  it("searches the English topics", async () => {
    await showEn();
    const box = screen.getByRole("searchbox", { name: "Search help" });
    fireEvent.change(box, { target: { value: "CODEOWNERS" } });
    expect(within(screen.getByRole("region", { name: "Search results" })).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["#koruma"]);
    expect(screen.getByRole("region", { name: "Search results" }).textContent).toContain("1 topic for");
    fireEvent.change(box, { target: { value: "SQUASH AND MERGE" } });
    expect(within(screen.getByRole("region", { name: "Search results" })).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["#pr"]);
    fireEvent.change(box, { target: { value: "zzznothing" } });
    expect(screen.getByRole("region", { name: "Search results" }).textContent).toContain("0 topics");
    expect(screen.getByText("No matching topics.")).toBeTruthy();
  });

  it("links inside the English guide stay on the page or in the app", () => {
    const context = { origin: "https://git.example.com", username: "ayse" };
    const known = new Set(EN.groups.flatMap((g) => g.sections.map((s) => s.id)));
    let count = 0;
    for (const s of EN.groups.flatMap((g) => g.sections)) {
      for (const [, href] of s.body(context).matchAll(/\]\(([^)]+)\)/g)) {
        count += 1;
        expect(href).toMatch(/^(#[a-z]+|\/settings\/[a-z-]+(#[a-z]+)?)$/);
        if (href!.startsWith("#")) expect(known.has(href!.slice(1))).toBe(true);
      }
    }
    expect(count).toBeGreaterThan(10);
  });

  it("has no Turkish left outside quoted server messages and code", () => {
    const context = { origin: "https://git.example.com", username: "ayse" };
    const prose = (text: string) =>
      text
        .replace(/(~~~~|```)[\s\S]*?\1/g, "") // code blocks (the suggested CI file is the product's own)
        .replace(/`[^`]*`/g, "") // inline code
        .replace(/"[^"]*"/g, ""); // quoted messages the server prints
    const texts = [
      ...EN.quickStart.flatMap((q) => [q.title, q.text]),
      ...EN.groups.flatMap((g) => [g.title, ...g.sections.flatMap((s) => [s.title, s.summary, prose(s.body(context))])]),
    ];
    for (const text of texts) expect(text).not.toMatch(/[çğıöşüÇĞİÖŞÜ]/);
  });
});
