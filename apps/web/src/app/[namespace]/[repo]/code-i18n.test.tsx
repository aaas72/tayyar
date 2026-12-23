import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "@/i18n";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { BranchesView } from "./branches/branches-view";
import { CloneBox, EmptyRepoHelp } from "./clone-box";
import { CodeOwnersCheck } from "./code-owners-check";
import { CompareView } from "./compare/compare-view";
import { RepoView } from "./repo-view";
import { SecurityView } from "./security/security-view";

const nav = vi.hoisted(() => ({
  router: { replace: vi.fn(), push: vi.fn() },
  params: { namespace: "ayse", repo: "demo" } as Record<string, string | string[]>,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => nav.router,
  usePathname: () => "/ayse/demo",
  useParams: () => nav.params,
  useSearchParams: () => new URLSearchParams(),
}));

beforeEach(() => {
  nav.params = { namespace: "ayse", repo: "demo" };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const R = "/api/v1/repos/ayse/demo";
const A = "a".repeat(40);
const B = "b".repeat(40);
const now = new Date().toISOString();
const session = { status: 200, body: sessionInfo({ mfaEnabled: true }) };
const english = (ui: React.ReactNode) =>
  render(
    <LocaleProvider initial="en">
      <SessionProvider>{ui}</SessionProvider>
    </LocaleProvider>,
  );
const repoBody = (permissions: string[] = ["repository.read", "repository.push"]) => ({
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
});
const REFS = { defaultBranch: "main", branches: [{ name: "feature/x", oid: B }, { name: "main", oid: A }], tags: [{ name: "v1", oid: A }] };
const commit = (oid: string, subject: string) => ({
  oid,
  parents: [],
  subject,
  authorName: "Ada",
  authorEmail: "ada@example.test",
  authoredAt: now,
  committerName: "Ada",
  committerEmail: "ada@example.test",
  committedAt: now,
});

describe("code screens in English (ADR-084)", () => {
  it("the repository home: about, counts with plurals, history and the README", async () => {
    mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: { status: 200, body: repoBody(["repository.read"]) },
      [`GET ${R}/refs`]: { status: 200, body: REFS },
      [`GET ${R}/tree`]: {
        status: 200,
        body: { ref: "main", commit: { oid: A, subject: "first", authorName: "Ada", authoredAt: now }, path: "", entries: [], truncated: false },
      },
      [`GET ${R}/releases`]: { status: 200, body: { items: [], latest: null, page: 1, pageSize: 20, total: 0, canManage: false } },
    });
    english(<RepoView mode="home" />);
    expect(await screen.findByRole("heading", { name: "About" })).toBeTruthy();
    expect(screen.getByText("No description provided.")).toBeTruthy();
    expect(screen.getByText("Personal repository")).toBeTruthy();
    expect(screen.getByRole("link", { name: "2 branches" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "1 tag" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Branch or tag" })).toBeTruthy();
    expect(await screen.findByRole("link", { name: "History" })).toBeTruthy();
    expect(await screen.findByText("No releases yet.")).toBeTruthy();
  });

  it("clone box and quick setup", () => {
    const body = repoBody();
    english(<EmptyRepoHelp repo={body as never} />);
    expect(screen.getByRole("heading", { name: "Quick setup" })).toBeTruthy();
    expect(screen.getByText("This repository is empty. Files will appear here after the first push.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Create new file" })).toBeTruthy();
    expect(screen.getByText(/git commit -m "first commit"/)).toBeTruthy();
    expect(screen.getByLabelText("Clone URL")).toBeTruthy();
    expect(screen.getByText(/Git asking for a password\?/).textContent).toBe(
      "Git asking for a password? Connect your computer: one command sets it up; your account password does not work with Git.",
    );
    cleanup();
    english(<CloneBox repo={body as never} />);
    expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
  });

  it("branches: list, labels and the updated line in English word order", async () => {
    mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: { status: 200, body: repoBody() },
      [`GET ${R}/branches`]: {
        status: 200,
        body: {
          defaultBranch: "main",
          truncated: false,
          branches: [
            { name: "main", isDefault: true, protected: true, commit: commit(A, "on main") },
            { name: "feature/x", isDefault: false, protected: false, commit: commit(B, "on feature") },
          ],
        },
      },
    });
    english(<BranchesView />);
    const row = await screen.findByTestId("branch-main");
    expect(row.textContent).toContain("default");
    expect(row.textContent).toContain("protected");
    expect(row.textContent).toMatch(/Ada updated/);
    expect(screen.getByRole("form", { name: "Create branch" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete branch feature/x" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Compare" })).toBeTruthy();
  });

  it("compare: the summary with plurals", async () => {
    nav.params = { namespace: "ayse", repo: "demo", spec: ["main...feature", "x"] };
    mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: { status: 200, body: repoBody(["repository.read"]) },
      [`GET ${R}/refs`]: { status: 200, body: REFS },
      [`GET ${R}/compare`]: {
        status: 200,
        body: { base: { ref: "main", oid: A }, head: { ref: "feature/x", oid: B }, mergeBase: A, ahead: 2, behind: 1, commits: [commit(B, "feature work")], diff: null },
      },
    });
    english(<CompareView />);
    expect((await screen.findByTestId("compare-summary")).textContent).toBe("feature/x is 2 commits ahead of main, 1 commit behind. Merge base aaaaaaa.");
    expect(screen.getByRole("heading", { name: "Compare changes" })).toBeTruthy();
    expect(screen.getByLabelText("Compare (head)")).toBeTruthy();
  });

  it("CODEOWNERS problems", async () => {
    mockApi({ [`GET ${R}/code-owners`]: { status: 200, body: { ref: "main", path: "CODEOWNERS", problems: [{ line: 4, kind: "invalid_owner", value: "@a" }] } } });
    english(<CodeOwnersCheck fullName="ayse/demo" refName="main" path="CODEOWNERS" />);
    const box = await screen.findByTestId("code-owners-problems");
    expect(box.textContent).toContain("This CODEOWNERS file has 1 problem");
    expect(box.querySelector("li")!.textContent).toBe("Line 4: Invalid owner @a: not a username.");
  });

  it("dependency alerts", async () => {
    mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: { status: 200, body: repoBody(["repository.read"]) },
      [`GET ${R}/security/alerts`]: {
        status: 200,
        body: {
          items: [],
          page: 1,
          pageSize: 50,
          total: 0,
          counts: { open: 0, fixed: 0, dismissed: 0 },
          severities: { critical: 0, high: 0, moderate: 0, low: 0, unknown: 0 },
          scan: null,
          database: [{ ecosystem: "npm", importedAt: now, stale: false }],
          viewer: { canManage: false },
        },
      },
    });
    english(<SecurityView />);
    expect(await screen.findByRole("heading", { name: "Dependency alerts" })).toBeTruthy();
    expect(await screen.findByText("No open alerts.")).toBeTruthy();
    expect(screen.getByText("This repository has not been scanned yet; the default branch is scanned on the next push.")).toBeTruthy();
  });
});
