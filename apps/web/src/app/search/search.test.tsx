import type { Repository } from "@tayyar/shared";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileFinder } from "@/components/file-finder";
import { SearchBox } from "@/components/search-box";
import { RepoNavProvider, usePublishRepo } from "@/lib/repo-nav";
import { SessionProvider } from "@/lib/session";
import { LocaleProvider } from "@/i18n";
import { syncCurrentLocale } from "@/i18n/dictionaries";
import { mockApi, sessionInfo } from "@/test-utils";
import { SearchView } from "./search-view";

const nav = vi.hoisted(() => ({ router: { replace: vi.fn(), push: vi.fn() }, search: new URLSearchParams(), pathname: "/" }));
vi.mock("next/navigation", () => ({ useRouter: () => nav.router, usePathname: () => nav.pathname, useSearchParams: () => nav.search }));

beforeEach(() => {
  nav.router.push.mockReset();
  nav.search = new URLSearchParams();
  nav.pathname = "/";
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const repo = {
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
  access: { role: "READER", viaSystemRole: false, permissions: ["repository.read"], overridePermissions: [] },
  cloneUrls: { https: "http://localhost/ayse/demo.git", ssh: null },
} as unknown as Repository;
const PATHS = "/api/v1/repos/ayse/demo/paths";
const pathsBody = { ref: "main", commit: "a".repeat(40), paths: ["src/hooks/useAuth.ts", "src/app/page.tsx", "README.md"], truncated: false };
const XSS = '<img src=x onerror="alert(1)">';

const response = (extra: object = {}) => ({
  total: 2,
  capped: false,
  page: 1,
  pageSize: 20,
  files: [
    {
      repository: { namespace: "ayse", slug: "demo", defaultBranch: "main" },
      path: "src/hooks/useAuth.ts",
      language: "typescript",
      groups: [
        {
          lines: [
            { number: 3, text: `// ${XSS}`, ranges: [] },
            { number: 4, text: "export function useAuth() {", ranges: [[16, 23]] },
          ],
        },
      ],
      more: true,
    },
    {
      repository: { namespace: "ekip", slug: "site", defaultBranch: "main" },
      path: "lib/auth.py",
      language: "python",
      groups: [{ lines: [{ number: 1, text: "def useAuth():", ranges: [[4, 11]] }] }],
      more: false,
    },
  ],
  facets: {
    repositories: [
      { namespace: "ayse", slug: "demo", count: 1 },
      { namespace: "ekip", slug: "site", count: 1 },
    ],
    languages: [
      { id: "typescript", name: "TypeScript", count: 1 },
      { id: "python", name: "Python", count: 1 },
    ],
  },
  indexing: [],
  partial: [],
  ...extra,
});

const session = { status: 200, body: sessionInfo() };
const wrap = (ui: ReactNode) =>
  render(
    <SessionProvider>
      <RepoNavProvider>{ui}</RepoNavProvider>
    </SessionProvider>,
  );

function InRepo({ children }: { children: ReactNode }) {
  usePublishRepo(repo, "code");
  return <>{children}</>;
}

describe("SearchView (/search, ADR-068)", () => {
  it("shows file cards with highlighted matches as text, line links and facets that toggle qualifiers", async () => {
    nav.search = new URLSearchParams({ q: "useAuth" });
    const calls = mockApi({ "GET /api/v1/auth/session": session, "GET /api/v1/search/code": { status: 200, body: response() } });
    wrap(<SearchView />);
    expect(await screen.findByText("2 sonuç")).toBeTruthy();
    expect(calls.find((c) => c.url.startsWith("/api/v1/search/code"))!.url).toBe("/api/v1/search/code?q=useAuth&page=1");

    const results = screen.getByRole("region", { name: "Sonuçlar" });
    const marks = [...results.querySelectorAll("mark")].map((m) => m.textContent);
    expect(marks).toEqual(["useAuth", "useAuth"]);
    // file content is text, never markup
    expect(results.querySelector("img")).toBeNull();
    expect(results.textContent).toContain(XSS);
    expect(screen.getByRole("link", { name: "src/hooks/useAuth.ts satır 4" }).getAttribute("href")).toBe("/ayse/demo/blob/main/src/hooks/useAuth.ts#L4");
    expect(screen.getByRole("link", { name: "Dosyada başka eşleşmeler de var" })).toBeTruthy();

    const filters = screen.getByRole("complementary", { name: "Filtreler" });
    expect(within(filters).getByRole("link", { name: /ekip\/site/ }).getAttribute("href")).toBe("/search?q=useAuth+repo%3Aekip%2Fsite");
    expect(within(filters).getByRole("link", { name: /Python/ }).getAttribute("href")).toBe("/search?q=useAuth+lang%3Apython");
  });

  it("an active filter is marked and its link removes it; Aa toggles case:yes", async () => {
    nav.search = new URLSearchParams({ q: "useAuth lang:python" });
    mockApi({ "GET /api/v1/auth/session": session, "GET /api/v1/search/code": { status: 200, body: response() } });
    wrap(<SearchView />);
    const python = await screen.findByRole("link", { name: /Python/ });
    expect(python.getAttribute("aria-current")).toBe("true");
    expect(python.getAttribute("href")).toBe("/search?q=useAuth");
    fireEvent.click(screen.getByRole("button", { name: "Büyük/küçük harfe duyarlı" }));
    expect(nav.router.push).toHaveBeenCalledWith("/search?q=useAuth+lang%3Apython+case%3Ayes");
  });

  it("inside a repository: the repository endpoint, a scope line, no repository filter", async () => {
    nav.search = new URLSearchParams({ q: "x", repo: "ayse/demo" });
    const calls = mockApi({ "GET /api/v1/auth/session": session, "GET /api/v1/repos/ayse/demo/search/code": { status: 200, body: response() } });
    wrap(<SearchView />);
    expect(await screen.findByText(/içinde aranıyor/)).toBeTruthy();
    // the scope line shows before the search request goes out
    await waitFor(() => expect(calls.some((c) => c.url.startsWith("/api/v1/repos/ayse/demo/search/code?q=x"))).toBe(true));
    expect(screen.queryByRole("navigation", { name: "Repo" })).toBeNull();
    expect(screen.getByRole("link", { name: "Tüm repolarda ara" }).getAttribute("href")).toBe("/search?q=x");
  });

  it("notes indexing and partial repositories; an empty result says so", async () => {
    nav.search = new URLSearchParams({ q: "nothing" });
    mockApi({
      "GET /api/v1/auth/session": session,
      "GET /api/v1/search/code": { status: 200, body: response({ total: 0, files: [], facets: { repositories: [], languages: [] }, indexing: ["ayse/yeni"], partial: ["ekip/dev"] }) },
    });
    wrap(<SearchView />);
    expect(await screen.findByText("Sonuç bulunamadı.")).toBeTruthy();
    expect(screen.getByText(/Dizinleniyor.*ayse\/yeni/)).toBeTruthy();
    expect(screen.getByText(/boyut sınırını.*ekip\/dev/)).toBeTruthy();
  });

  it("explains API errors in Turkish", async () => {
    nav.search = new URLSearchParams({ q: "ab" });
    mockApi({ "GET /api/v1/auth/session": session, "GET /api/v1/search/code": { status: 400, body: { message: "term_too_short" } } });
    wrap(<SearchView />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/en az 3 karakter/);
  });

  it("without a query: help, no request; submitting goes to the address", async () => {
    const calls = mockApi({ "GET /api/v1/auth/session": session });
    wrap(<SearchView />);
    fireEvent.change(await screen.findByRole("searchbox", { name: "Aranacak metin" }), { target: { value: " useAuth " } });
    fireEvent.click(screen.getByRole("button", { name: "Ara" }));
    expect(nav.router.push).toHaveBeenCalledWith("/search?q=useAuth");
    expect(calls.some((c) => c.url.includes("/search/code"))).toBe(false);
    expect(screen.getByText(/repo:ekip\/site/)).toBeTruthy();
  });
});

describe("SearchBox (top bar)", () => {
  it("outside a repository: one choice, all repositories; `/` focuses it", async () => {
    mockApi({});
    wrap(<SearchBox />);
    const box = screen.getByRole("combobox", { name: "Kod ara" });
    fireEvent.keyDown(window, { key: "/" });
    expect(document.activeElement).toBe(box);
    fireEvent.change(box, { target: { value: "useAuth" } });
    const options = screen.getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["useAuth — tüm repolar"]);
    fireEvent.keyDown(box, { key: "Enter" });
    expect(nav.router.push).toHaveBeenCalledWith("/search?q=useAuth");
  });

  it("inside a repository: this repository first, then all, then matching files", async () => {
    nav.pathname = "/ayse/demo";
    const calls = mockApi({ [`GET ${PATHS}`]: { status: 200, body: pathsBody } });
    wrap(
      <InRepo>
        <SearchBox />
      </InRepo>,
    );
    const box = screen.getByRole("combobox", { name: /ayse\/demo içinde/ });
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: "auth" } });
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(3));
    expect(calls.find((c) => c.url.startsWith(PATHS))!.url).toBe(`${PATHS}?ref=main`);
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["auth — bu repoda", "auth — tüm repolar", "src/hooks/useAuth.ts"]);
    fireEvent.keyDown(box, { key: "Enter" });
    expect(nav.router.push).toHaveBeenLastCalledWith("/search?q=auth&repo=ayse%2Fdemo");

    fireEvent.change(box, { target: { value: "auth" } });
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(screen.getAllByRole("option")[2]!.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(box, { key: "Enter" });
    expect(nav.router.push).toHaveBeenLastCalledWith("/ayse/demo/blob/main/src/hooks/useAuth.ts");
  });

  it("narrow screen: `/` and the icon open the search page with the repository scope", () => {
    nav.pathname = "/ayse/demo";
    mockApi({});
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q }));
    wrap(
      <InRepo>
        <SearchBox />
      </InRepo>,
    );
    expect(screen.getByRole("link", { name: "Kod ara" }).getAttribute("href")).toBe("/search?repo=ayse%2Fdemo");
    fireEvent.keyDown(window, { key: "/" });
    expect(nav.router.push).toHaveBeenCalledWith("/search?repo=ayse%2Fdemo");
  });

  it("`/` typed into a field stays in the field", () => {
    mockApi({});
    render(
      <>
        <textarea aria-label="Yorum" />
        <SearchBox />
      </>,
    );
    const note = screen.getByRole("textbox", { name: "Yorum" });
    note.focus();
    fireEvent.keyDown(note, { key: "/" });
    expect(document.activeElement).toBe(note);
  });
});

describe("FileFinder (go to file)", () => {
  it("`t` opens it; typing filters the paths of the shown ref; Enter opens the file", async () => {
    const calls = mockApi({ [`GET ${PATHS}`]: { status: 200, body: { ...pathsBody, ref: "dev" } } });
    render(<FileFinder repo={repo} refName="dev" />);
    fireEvent.keyDown(window, { key: "t" });
    const input = await screen.findByRole("combobox", { name: "Dosya adı" });
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(3));
    expect(calls.find((c) => c.url.startsWith(PATHS))!.url).toBe(`${PATHS}?ref=dev`);
    fireEvent.change(input, { target: { value: "page" } });
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["src/app/page.tsx"]);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(nav.router.push).toHaveBeenCalledWith("/ayse/demo/blob/dev/src/app/page.tsx");
  });

  it("says when nothing matches or the list cannot be loaded", async () => {
    mockApi({ [`GET ${PATHS}`]: { status: 404, body: { message: "ref_not_found" } } });
    render(<FileFinder repo={repo} refName="yok" />);
    fireEvent.click(screen.getByRole("button", { name: "Dosyaya git" }));
    expect(await screen.findByText("Dosya listesi alınamadı.")).toBeTruthy();
  });
});

describe("SearchView in English (ADR-084)", () => {
  afterEach(() => syncCurrentLocale("tr"));

  it("the form, the help and the repository scope line are in English", async () => {
    nav.search = new URLSearchParams({ repo: "ayse/demo" });
    mockApi({ "GET /api/v1/auth/session": session });
    render(
      <LocaleProvider initial="en">
        <SessionProvider>
          <RepoNavProvider>
            <SearchView />
          </RepoNavProvider>
        </SessionProvider>
      </LocaleProvider>,
    );
    expect(await screen.findByRole("heading", { name: "Code search" })).toBeTruthy();
    expect(screen.getByLabelText("Search text")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Case sensitive" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Search" })).toBeTruthy();
    expect(screen.getByText(/Searching in/).textContent).toBe("Searching in ayse/demo · Search all repositories");
    expect(screen.getByText(/searches one repository/).textContent).toBe("repo:ekip/site searches one repository, path:src/ a path, ext:ts a file extension, lang:python a language.");
  });
});
