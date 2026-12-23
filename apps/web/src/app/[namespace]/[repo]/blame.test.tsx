import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { blameBlocks } from "./blame-lines";
import { RepoView } from "./repo-view";

const nav = vi.hoisted(() => ({
  router: { replace: vi.fn(), push: vi.fn() },
  params: { namespace: "ayse", repo: "demo" } as { namespace: string; repo: string; spec?: string[] },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => nav.router,
  usePathname: () => "/ayse/demo",
  useParams: () => nav.params,
}));

beforeEach(() => {
  nav.params = { namespace: "ayse", repo: "demo", spec: ["main", "src", "app.ts"] };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

const R = "/api/v1/repos/ayse/demo";
const OID = "1".repeat(40);
const C1 = "a".repeat(40);
const C2 = "b".repeat(40);
const C3 = "c".repeat(40);
const XSS = '<img src=x onerror="alert(1)">';
const wrap = (ui: React.ReactNode) => render(<SessionProvider>{ui}</SessionProvider>);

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
  access: { role: "OWNER", viaSystemRole: false, permissions: ["repository.read"], overridePermissions: [] },
  cloneUrls: { https: "http://127.0.0.1:3000/ayse/demo.git", ssh: null },
};
const REFS = { defaultBranch: "main", branches: [{ name: "main", oid: OID }], tags: [] };
const blob = (display = "text", content: string | null = "bir\niki\nüç\ndört\n") => ({
  ref: "main",
  commitOid: OID,
  path: "src/app.ts",
  name: "app.ts",
  oid: OID,
  size: 20,
  display,
  content,
});
const BLAME = {
  ref: "main",
  commit: OID,
  path: "src/app.ts",
  lines: ["bir", XSS, "üç", "dört"],
  commits: {
    [C1]: { author: "Ayşe", authorTime: 1_700_000_000, summary: `İlk ${XSS}`, previous: null, boundary: true },
    [C2]: { author: "Mehmet <m>", authorTime: 1_750_000_000, summary: "İkinci", previous: { oid: C1, path: "src/eski ad.ts" }, boundary: false },
    [C3]: { author: "Elif", authorTime: 1_800_000_000, summary: "Son", previous: { oid: C2, path: "src/app.ts" }, boundary: false },
  },
  ranges: [
    { start: 1, count: 1, commit: C1, originalStart: 1 },
    { start: 2, count: 1, commit: C2, originalStart: 5 },
    { start: 3, count: 1, commit: C2, originalStart: 7 },
    { start: 4, count: 1, commit: C3, originalStart: 4 },
  ],
};
const api = (extra: Record<string, { status: number; body: unknown }> = {}) =>
  mockApi({
    "GET /api/v1/auth/session": { status: 200, body: sessionInfo({ mfaEnabled: true }) },
    [`GET ${R}`]: { status: 200, body: repo },
    [`GET ${R}/refs`]: { status: 200, body: REFS },
    [`GET ${R}/blob`]: { status: 200, body: blob() },
    [`GET ${R}/blame`]: { status: 200, body: BLAME },
    ...extra,
  });

describe("blame (ADR-069)", () => {
  it("merges adjacent ranges of one commit into one block", () => {
    expect(blameBlocks(BLAME as never).map((b) => [b.start, b.count, b.commit])).toEqual([
      [1, 1, C1],
      [2, 2, C2],
      [4, 1, C3],
    ]);
  });

  it("shows each block with date, author, subject, short id, age and the blame before it; text stays text", async () => {
    const calls = api();
    const { container } = wrap(<RepoView mode="blame" />);
    const table = await screen.findByTestId("blame");
    expect(calls.some((c) => c.url === `${R}/blame?ref=main&path=src%2Fapp.ts`)).toBe(true);
    const blocks = table.querySelectorAll("tbody");
    expect([...blocks].map((b) => b.getAttribute("data-commit"))).toEqual([C1, C2, C3]);
    expect(blocks[1]!.querySelectorAll("tr")).toHaveLength(2);
    // lines keep their numbers and anchors
    expect([...table.querySelectorAll("tr")].map((r) => r.id)).toEqual(["L1", "L2", "L3", "L4"]);
    // markup in lines and subjects is text
    expect(table.textContent).toContain(XSS);
    expect(container.querySelector("img, script")).toBeNull();
    const first = within(blocks[0] as HTMLElement);
    expect(first.getByRole("link", { name: `İlk ${XSS}` }).getAttribute("href")).toBe(`/ayse/demo/commit/${C1}`);
    expect(first.getByRole("link", { name: "aaaaaaa" }).getAttribute("href")).toBe(`/ayse/demo/commit/${C1}`);
    expect(first.getByText("Ayşe")).toBeTruthy();
    // the first commit has nothing before it
    expect(first.queryByRole("link", { name: /öncesindeki blame/ })).toBeNull();
    // the blame before C2, at its old path and line
    expect(within(blocks[1] as HTMLElement).getByRole("link", { name: "bbbbbbb öncesindeki blame" }).getAttribute("href")).toBe(
      `/ayse/demo/blame/${C1}/src/eski%20ad.ts#L5`,
    );
    // oldest lightest, newest darkest
    expect([...table.querySelectorAll("[data-tone]")].map((t) => t.getAttribute("data-tone"))).toEqual(["0", "2", "4"]);
    expect(table.querySelector("[data-tone='4']")?.className).toContain("bg-heat-4");
  });

  it("switches between Kod and Blame in the file header", async () => {
    api();
    wrap(<RepoView mode="blame" />);
    const switcher = await screen.findByTestId("view-switch");
    expect(within(switcher).getByRole("link", { name: "Kod" }).getAttribute("href")).toBe("/ayse/demo/blob/main/src/app.ts");
    expect(within(switcher).getByRole("link", { name: "Blame" }).getAttribute("aria-current")).toBe("page");
    cleanup();

    const calls = api();
    wrap(<RepoView mode="blob" />);
    await screen.findByTestId("code");
    const s = screen.getByTestId("view-switch");
    expect(within(s).getByRole("link", { name: "Blame" }).getAttribute("href")).toBe("/ayse/demo/blame/main/src/app.ts");
    expect(within(s).getByRole("link", { name: "Kod" }).getAttribute("aria-current")).toBe("page");
    // the code view does not ask for blame
    expect(calls.some((c) => c.url.includes("/blame"))).toBe(false);
  });

  it("marks the line in the address (#L3)", async () => {
    window.history.replaceState(null, "", "/ayse/demo/blame/main/src/app.ts#L3");
    Element.prototype.scrollIntoView = vi.fn();
    api();
    wrap(<RepoView mode="blame" />);
    expect((await screen.findByTestId("blame")).querySelector("tr[aria-current=location]")?.id).toBe("L3");
  });

  it("explains refused blames; binary files have no switch and no blame request", async () => {
    api({ [`GET ${R}/blame`]: { status: 422, body: { statusCode: 422, message: "blame_too_large" } } });
    wrap(<RepoView mode="blame" />);
    expect(await screen.findByText("Dosya blame için çok büyük (en fazla 1 MB ve 5.000 satır).")).toBeTruthy();
    cleanup();

    const calls = api({ [`GET ${R}/blob`]: { status: 200, body: blob("binary", null) } });
    wrap(<RepoView mode="blame" />);
    expect(await screen.findByText("İkili dosya görüntülenemiyor.", { exact: false })).toBeTruthy();
    expect(screen.queryByTestId("view-switch")).toBeNull();
    expect(calls.some((c) => c.url.includes("/blame"))).toBe(false);
  });

  it("an empty file says so", async () => {
    api({ [`GET ${R}/blame`]: { status: 200, body: { ...BLAME, lines: [], commits: {}, ranges: [] } } });
    wrap(<RepoView mode="blame" />);
    expect(await screen.findByText("Dosya boş.")).toBeTruthy();
  });
});
