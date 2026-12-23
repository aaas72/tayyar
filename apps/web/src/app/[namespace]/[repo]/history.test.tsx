import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DiffView } from "@/components/diff-view";
import { SessionProvider } from "@/lib/session";
import { parseCompareSpec } from "@/lib/repo";
import { mockApi, sessionInfo } from "@/test-utils";
import { BranchesView } from "./branches/branches-view";
import { CloneBox } from "./clone-box";
import { CodeMenu } from "./code-menu";
import { CommitView } from "./commit/commit-view";
import { CommitsView } from "./commits/commits-view";
import { CompareView } from "./compare/compare-view";
import { RepoSettings } from "./settings/repo-settings";

const nav = vi.hoisted(() => ({
  router: { replace: vi.fn(), push: vi.fn() },
  params: { namespace: "ayse", repo: "demo" } as Record<string, string | string[]>,
  search: new URLSearchParams(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => nav.router,
  usePathname: () => "/ayse/demo",
  useParams: () => nav.params,
  useSearchParams: () => nav.search,
}));

beforeEach(() => {
  nav.router.push.mockReset();
  nav.params = { namespace: "ayse", repo: "demo" };
  nav.search = new URLSearchParams();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const R = "/api/v1/repos/ayse/demo";
const A = "a".repeat(40);
const B = "b".repeat(40);
const now = new Date().toISOString();
const wrap = (ui: React.ReactNode) => render(<SessionProvider>{ui}</SessionProvider>);
const session = { status: 200, body: sessionInfo({ mfaEnabled: true }) };
const repo = (permissions: string[] = ["repository.read", "repository.push"], extra: object = {}) => ({
  status: 200,
  body: {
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
    access: { role: "OWNER", viaSystemRole: false, permissions, overridePermissions: [] },
    cloneUrls: { https: "http://127.0.0.1:3000/ayse/demo.git", ssh: "ssh://git@git.example:2222/ayse/demo.git" },
    ...extra,
  },
});
const REFS = {
  status: 200,
  body: { defaultBranch: "main", branches: [{ name: "feature/x", oid: B }, { name: "main", oid: A }], tags: [{ name: "v1", oid: A }] },
};
const commit = (oid: string, subject: string) => ({
  oid,
  parents: [],
  subject,
  authorName: "Ayşe",
  authorEmail: "ayse@example.test",
  authoredAt: now,
  committerName: "Ayşe",
  committerEmail: "ayse@example.test",
  committedAt: now,
});
const XSS = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
const diff = {
  fileCount: 3,
  additions: 2,
  deletions: 1,
  truncated: false,
  files: [
    {
      status: "modified",
      oldPath: "<b>a</b>.html",
      newPath: "<b>a</b>.html",
      oldMode: "100644",
      newMode: "100644",
      similarity: null,
      additions: 2,
      deletions: 1,
      binary: false,
      collapsed: null,
      hunks: [
        {
          header: "@@ -1,2 +1,3 @@",
          lines: [
            { kind: "context", oldLine: 1, newLine: 1, text: "keep" },
            { kind: "delete", oldLine: 2, newLine: null, text: "old" },
            { kind: "add", oldLine: null, newLine: 2, text: XSS },
            { kind: "add", oldLine: null, newLine: 3, text: "new" },
          ],
        },
      ],
    },
    { status: "renamed", oldPath: "x.txt", newPath: "y.txt", oldMode: "100644", newMode: "100644", similarity: 100, additions: 0, deletions: 0, binary: false, collapsed: null, hunks: [] },
    { status: "added", oldPath: null, newPath: "big.bin", oldMode: "000000", newMode: "100644", similarity: null, additions: 0, deletions: 0, binary: true, collapsed: "binary", hunks: [] },
  ],
};

describe("DiffView", () => {
  it("renders code, paths and markers as text, never as HTML (E12)", () => {
    const { container } = render(<DiffView diff={diff as never} />);
    expect(container.querySelector("script, img, b")).toBeNull();
    expect(screen.getAllByText(XSS).length).toBeGreaterThan(0);
    expect(screen.getAllByText("<b>a</b>.html").length).toBeGreaterThan(0);
    const added = container.querySelectorAll('tr[data-kind="add"]');
    expect(added).toHaveLength(2);
    expect(added[0]!.querySelectorAll("td")[1]!.textContent).toBe("2");
    expect(screen.getByText("x.txt → y.txt", { selector: "section span" })).toBeTruthy();
    expect(screen.getByText("İkili dosya; değişiklik gösterilmiyor.")).toBeTruthy();
    expect(screen.getByText("İçerik değişmedi.")).toBeTruthy();
  });

  it("explains truncated and oversized diffs", () => {
    render(<DiffView diff={{ ...diff, fileCount: 400, truncated: true, files: [{ ...diff.files[0], hunks: [], collapsed: "too_large" }] } as never} />);
    expect(screen.getByText(/yalnızca ilk 1 dosya gösteriliyor/)).toBeTruthy();
    expect(screen.getByText(/görüntüleme sınırını aşıyor/)).toBeTruthy();
  });
});

describe("CloneBox", () => {
  it("shows the HTTPS address, switches to SSH, hides SSH when the platform has none", () => {
    const body = repo().body;
    const { unmount } = render(<CloneBox repo={body as never} />);
    expect((screen.getByLabelText("Klonlama adresi") as HTMLInputElement).value).toBe("http://127.0.0.1:3000/ayse/demo.git");
    fireEvent.click(screen.getByRole("button", { name: "SSH" }));
    expect((screen.getByLabelText("Klonlama adresi") as HTMLInputElement).value).toBe("ssh://git@git.example:2222/ayse/demo.git");
    unmount();
    render(<CloneBox repo={{ ...body, cloneUrls: { https: body.cloneUrls.https, ssh: null } } as never} />);
    expect(screen.queryByRole("button", { name: "SSH" })).toBeNull();
  });
});

describe("CommitsView", () => {
  it("lists the default branch's history and loads older pages with the cursor", async () => {
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/refs`]: REFS,
      [`GET ${R}/commits`]: (call) =>
        call.url.includes("cursor=")
          ? { status: 200, body: { ref: "main", path: "", commits: [commit(B, "older one")], nextCursor: null } }
          : { status: 200, body: { ref: "main", path: "", commits: [commit(A, XSS)], nextCursor: "CUR" } },
    });
    wrap(<CommitsView />);
    expect(await screen.findByText(XSS)).toBeTruthy();
    expect(document.querySelector("script")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Daha eski commit'ler" }));
    expect(await screen.findByText("older one")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Daha eski commit'ler" })).toBeNull();
    const urls = calls.filter((c) => c.url.startsWith(`${R}/commits`)).map((c) => new URL(c.url, "http://x").searchParams);
    expect(urls.map((u) => [u.get("ref"), u.get("cursor")])).toEqual([
      ["main", null],
      ["main", "CUR"],
    ]);
  });

  it("splits /commits/<ref>/<path> against the branches", async () => {
    nav.params = { namespace: "ayse", repo: "demo", spec: ["feature", "x", "src", "a.ts"] };
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/refs`]: REFS,
      [`GET ${R}/commits`]: { status: 200, body: { ref: "feature/x", path: "src/a.ts", commits: [], nextCursor: null } },
    });
    wrap(<CommitsView />);
    expect(await screen.findByText("Bu yolda commit yok.")).toBeTruthy();
    const q = new URL(calls.find((c) => c.url.startsWith(`${R}/commits`))!.url, "http://x").searchParams;
    expect([q.get("ref"), q.get("path")]).toEqual(["feature/x", "src/a.ts"]);
  });
});

describe("CommitView", () => {
  it("shows the message body as text and the diff", async () => {
    nav.params = { namespace: "ayse", repo: "demo", sha: A };
    mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/commits/${A}`]: { status: 200, body: { commit: { ...commit(A, "Fix <b>bug</b>"), parents: [B], message: `Fix <b>bug</b>\n\n${XSS}` }, diff } },
    });
    wrap(<CommitView />);
    expect(await screen.findByRole("heading", { name: "Fix <b>bug</b>" })).toBeTruthy();
    expect(screen.getByTestId("commit-body").textContent).toBe(XSS);
    expect(document.querySelector("script, img")).toBeNull();
    expect(screen.getByRole("link", { name: "bbbbbbb" }).getAttribute("href")).toBe(`/ayse/demo/commit/${B}`);
    expect(screen.getByTestId("diff")).toBeTruthy();
  });

  it("refuses a malformed id without calling the API", async () => {
    nav.params = { namespace: "ayse", repo: "demo", sha: "main~1" };
    const calls = mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo() });
    wrap(<CommitView />);
    expect(await screen.findByText("Geçersiz commit kimliği.")).toBeTruthy();
    expect(calls.some((c) => c.url.includes("/commits/"))).toBe(false);
  });
});

describe("BranchesView", () => {
  const list = {
    status: 200,
    body: {
      defaultBranch: "main",
      truncated: false,
      branches: [
        { name: "main", isDefault: true, protected: true, commit: commit(A, "on main") },
        { name: "feature/x", isDefault: false, protected: false, commit: commit(B, "on feature") },
      ],
    },
  };

  it("marks protected branches; a refused delete shows the protection message", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/branches`]: { ...list, body: { ...list.body, branches: [list.body.branches[0], { ...list.body.branches[1], protected: true }] } },
      [`DELETE ${R}/branches/feature/x`]: { status: 403, body: { message: "branch_protected", reason: "deletion", patterns: ["feature/*"] } },
    });
    wrap(<BranchesView />);
    expect((await screen.findByTestId("branch-main")).textContent).toContain("korumalı");
    expect(screen.getByTestId("branch-feature/x").textContent).toContain("korumalı");
    fireEvent.click(screen.getByRole("button", { name: "feature/x dalını sil" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Bu dal bir koruma kuralı altında; kural bu işleme izin vermiyor.");
  });

  it("creates from a chosen source and deletes with the shown oid; the default branch has no delete", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/branches`]: list,
      [`POST ${R}/branches`]: { status: 201, body: { name: "new", isDefault: false, commit: commit(B, "x") } },
      [`DELETE ${R}/branches/feature/x`]: { status: 204 },
    });
    wrap(<BranchesView />);
    await screen.findByTestId("branch-feature/x");
    expect(within(screen.getByTestId("branch-main")).queryByRole("button")).toBeNull();

    const form = screen.getByRole("form", { name: "Dal oluştur" });
    fireEvent.change(within(form).getByLabelText("Yeni dal"), { target: { value: "new" } });
    fireEvent.change(within(form).getByLabelText("Kaynak"), { target: { value: "feature/x" } });
    fireEvent.submit(form);
    await waitFor(() => expect(calls.find((c) => c.method === "POST")?.body).toEqual({ name: "new", from: "feature/x" }));

    fireEvent.click(screen.getByRole("button", { name: "feature/x dalını sil" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE")).toBe(true));
    expect(calls.find((c) => c.method === "DELETE")!.url).toBe(`${R}/branches/feature/x?expectedOid=${B}`);
  });

  it("refuses an invalid name locally and shows API conflicts in Turkish", async () => {
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/branches`]: list,
      [`POST ${R}/branches`]: { status: 409, body: { message: "branch_exists" } },
    });
    wrap(<BranchesView />);
    const form = await screen.findByRole("form", { name: "Dal oluştur" });
    fireEvent.change(within(form).getByLabelText("Yeni dal"), { target: { value: "a..b" } });
    fireEvent.submit(form);
    expect((await screen.findByRole("alert")).textContent).toBe("Geçersiz dal adı.");
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    fireEvent.change(within(form).getByLabelText("Yeni dal"), { target: { value: "main" } });
    fireEvent.submit(form);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Bu adla bir dal zaten var."));
  });

  it("a REPORTER and an archived repository get no write controls", async () => {
    mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(["repository.read"]), [`GET ${R}/branches`]: list });
    const { unmount } = wrap(<BranchesView />);
    await screen.findByTestId("branch-feature/x");
    expect(screen.queryByRole("form", { name: "Dal oluştur" })).toBeNull();
    expect(screen.queryByRole("button", { name: /sil/ })).toBeNull();
    unmount();
    mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(undefined, { isArchived: true }), [`GET ${R}/branches`]: list });
    wrap(<BranchesView />);
    await screen.findByTestId("branch-feature/x");
    expect(screen.queryByRole("form", { name: "Dal oluştur" })).toBeNull();
  });
});

describe("CompareView", () => {
  it("parses base...head with slashes and shows ahead/behind, commits and the diff", async () => {
    expect(parseCompareSpec(["main...feature", "x"])).toEqual({ base: "main", head: "feature/x" });
    expect(parseCompareSpec(["main"])).toBeNull();
    expect(parseCompareSpec(["a...b...c"])).toBeNull();

    nav.params = { namespace: "ayse", repo: "demo", spec: ["main...feature", "x"] };
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/refs`]: REFS,
      [`GET ${R}/compare`]: {
        status: 200,
        body: { base: { ref: "main", oid: A }, head: { ref: "feature/x", oid: B }, mergeBase: A, ahead: 2, behind: 1, commits: [commit(B, "feature work")], diff },
      },
    });
    wrap(<CompareView />);
    expect((await screen.findByTestId("compare-summary")).textContent).toContain("2 commit ileride, 1 commit geride");
    expect(screen.getByText("feature work")).toBeTruthy();
    expect(screen.getByTestId("diff")).toBeTruthy();
    const q = new URL(calls.find((c) => c.url.startsWith(`${R}/compare`))!.url, "http://x").searchParams;
    expect([q.get("base"), q.get("head")]).toEqual(["main", "feature/x"]);

    fireEvent.change(screen.getByLabelText("Karşılaştırılan (head)"), { target: { value: "v1" } });
    fireEvent.submit(screen.getByRole("form", { name: "Karşılaştır" }));
    expect(nav.router.push).toHaveBeenCalledWith("/ayse/demo/compare/main...v1");
  });

  it("says so when there is no common history", async () => {
    nav.params = { namespace: "ayse", repo: "demo", spec: ["main...feature", "x"] };
    mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/refs`]: REFS,
      [`GET ${R}/compare`]: { status: 200, body: { base: { ref: "main", oid: A }, head: { ref: "feature/x", oid: B }, mergeBase: null, ahead: 1, behind: 1, commits: [], diff: null } },
    });
    wrap(<CompareView />);
    expect(await screen.findByText(/ortak bir geçmişe sahip değil/)).toBeTruthy();
  });
});

describe("Default branch setting", () => {
  it("changes the default branch with PATCH", async () => {
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(["repository.read", "repository.settings"]),
      [`GET ${R}/refs`]: REFS,
      "GET /api/v1/namespaces/creatable": { status: 200, body: [] },
      [`PATCH ${R}`]: { status: 200, body: { ...repo(["repository.read", "repository.settings"]).body, defaultBranch: "feature/x" } },
    });
    wrap(<RepoSettings />);
    const form = await screen.findByRole("form", { name: "Varsayılan dal" });
    fireEvent.change(within(form).getByLabelText("Dal"), { target: { value: "feature/x" } });
    fireEvent.submit(form);
    await waitFor(() => expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ defaultBranch: "feature/x" }));
    expect(await screen.findByText('Varsayılan dal "feature/x" oldu.')).toBeTruthy();
  });
});

/** ADR-063: the "Kod" menu holds the clone box and the downloads (P8-07); choosing SSH keeps it open. */
describe("CodeMenu", () => {
  it("clones and downloads the ref, encoded", () => {
    const { container } = render(<CodeMenu repo={repo().body as never} refName="feature/ü x" />);
    const details = container.querySelector("details")!;
    details.open = true;
    expect(screen.getByRole("link", { name: "ZIP" }).getAttribute("href")).toBe("/api/v1/repos/ayse/demo/download?ref=feature%2F%C3%BC+x&format=zip");
    expect(screen.getByRole("link", { name: "tar.gz" }).getAttribute("href")).toBe("/api/v1/repos/ayse/demo/download?ref=feature%2F%C3%BC+x&format=tar.gz");
    fireEvent.click(screen.getByRole("button", { name: "SSH" }));
    expect(details.open).toBe(true);
    expect((screen.getByLabelText("Klonlama adresi") as HTMLInputElement).value).toBe("ssh://git@git.example:2222/ayse/demo.git");
  });
});
