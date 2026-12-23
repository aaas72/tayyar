import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/lib/session";
import { LocaleProvider } from "@/i18n";
import { syncCurrentLocale } from "@/i18n/dictionaries";
import { mockApi, sessionInfo } from "@/test-utils";
import { ProfileView } from "./profile-view";

const nav = vi.hoisted(() => ({ params: { namespace: "mehmet" }, search: new URLSearchParams() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => `/${nav.params.namespace}`,
  useParams: () => nav.params,
  useSearchParams: () => nav.search,
}));
afterEach(cleanup);

const at = new Date().toISOString();
const PROFILE = {
  user: { username: "mehmet", displayName: "Mehmet Kaya", joinedAt: "2026-03-10T09:00:00.000Z" },
  activity: {
    from: "2025-12-01",
    to: "2026-12-06",
    timeZone: "Europe/Istanbul",
    total: 6,
    days: [
      { date: "2026-12-05", count: 2 },
      { date: "2026-12-06", count: 4 },
    ],
    byKind: { push: 2, pull_opened: 1, pull_merged: 1, review: 1, comment: 1, release: 0 },
  },
  recent: [
    { kind: "push", at, repository: "odeme/api", pull: null, refs: ["main", "v1.2.0"], reviewState: null },
    { kind: "pull_merged", at, repository: "odeme/api", pull: { number: 12, title: "Ödeme akışı" }, refs: [], reviewState: null },
    { kind: "review", at, repository: "odeme/web", pull: { number: 3, title: "Tema" }, refs: [], reviewState: "APPROVED" },
    { kind: "release", at, repository: "odeme/api", pull: null, refs: ["v1.2.0"], reviewState: null },
  ],
};

const REPOS = {
  items: [{ id: "r1", namespace: "mehmet", namespaceKind: "USER", slug: "notlar", fullName: "mehmet/notlar", description: "Kişisel notlar", defaultBranch: "main", isArchived: false, isEmpty: false, createdAt: at }],
  page: 1,
  pageSize: 50,
  total: 1,
};

const show = (profile: object | { status: number }, username = "mehmet", tab?: string) => {
  nav.search = new URLSearchParams(tab ? { tab } : {});
  const calls = mockApi({
    "GET /api/v1/auth/session": { status: 200, body: sessionInfo({ role: "USER" }) },
    [`GET /api/v1/users/${username}/profile`]: "status" in profile ? { status: profile.status as number, body: { message: "user_not_found" } } : { status: 200, body: profile },
    "GET /api/v1/repos": { status: 200, body: REPOS },
  });
  nav.params = { namespace: username };
  render(
    <SessionProvider>
      <ProfileView />
    </SessionProvider>,
  );
  return calls;
};

/** Profile page (ADR-047): person, calendar, kinds, recent activity, repositories. */
describe("ProfileView", () => {
  it("shows the person, the year's total, the calendar and counts by kind", async () => {
    const calls = show(PROFILE);
    expect(await screen.findByRole("heading", { name: "Mehmet Kaya" })).toBeTruthy();
    expect(screen.getByText(/Mart 2026 tarihinde katıldı/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "6 katkı, son bir yılda" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "6 katkı, son bir yılda" })).toBeTruthy();
    const kinds = screen.getByRole("list", { name: "Türlere göre" });
    expect(within(kinds).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Push 2", "Açılan PR 1", "Merge 1", "Review 1", "Yorum 1", "Sürüm 0"]);
    expect(screen.getByText("Yalnızca erişebildiğiniz repolar sayılır")).toBeTruthy();
    // overview tab: no repository list, only the count on the tab
    const tabs = screen.getByRole("navigation", { name: "Profil" });
    expect(within(tabs).getByRole("link", { name: "Genel bakış" }).getAttribute("aria-current")).toBe("page");
    expect(within(tabs).getByRole("link", { name: /^Repolar/ }).getAttribute("href")).toBe("/mehmet?tab=repos");
    await waitFor(() => expect(within(tabs).getByRole("link", { name: /^Repolar/ }).textContent).toBe("Repolar1"));
    expect(screen.queryByRole("search")).toBeNull();
    expect(calls.some((c) => c.url === "/api/v1/repos?namespace=mehmet&page=1")).toBe(true);
    // someone else's profile: no account settings button
    expect(screen.queryByRole("link", { name: "Hesap ayarları" })).toBeNull();
  });

  it("recent activity says what happened where, with links", async () => {
    show(PROFILE);
    const rows = await screen.findAllByRole("listitem");
    const recent = rows.filter((li) => li.closest("ol"));
    expect(recent).toHaveLength(4);
    expect(recent[0]!.textContent).toContain("odeme/api reposuna push etti mainv1.2.0");
    expect(within(recent[1]!).getByRole("link", { name: "#12 Ödeme akışı" }).getAttribute("href")).toBe("/odeme/api/pull/12");
    expect(recent[2]!.textContent).toContain("#3 Tema onayladı");
    expect(within(recent[3]!).getByRole("link", { name: "v1.2.0" }).getAttribute("href")).toBe("/odeme/api/releases/tag/v1.2.0");
    expect(within(recent[0]!).getByRole("link", { name: "odeme/api" }).getAttribute("href")).toBe("/odeme/api");
  });

  it("Repolar tab: the person's repositories the viewer can see, with search; the card stays", async () => {
    show(PROFILE, "mehmet", "repos");
    const tabs = await screen.findByRole("navigation", { name: "Profil" });
    expect(within(tabs).getByRole("link", { name: /^Repolar/ }).getAttribute("aria-current")).toBe("page");
    expect((await screen.findByRole("link", { name: "mehmet/notlar" })).getAttribute("href")).toBe("/mehmet/notlar");
    expect(screen.getByRole("search")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Mehmet Kaya" })).toBeTruthy();
    expect(screen.queryByText("Son etkinlikler")).toBeNull();
    expect(screen.queryByRole("group", { name: /katkı/ })).toBeNull();
  });

  it("narrow screens read the card first, then the tabs, then the tab content", async () => {
    show(PROFILE);
    const heading = await screen.findByRole("heading", { name: "Mehmet Kaya" });
    const tabs = screen.getByRole("navigation", { name: "Profil" });
    const calendar = screen.getByRole("group", { name: "6 katkı, son bir yılda" });
    expect(heading.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tabs.compareDocumentPosition(calendar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("own profile: a link to the account settings", async () => {
    show({ ...PROFILE, user: { ...PROFILE.user, username: "ayse", displayName: "Ayşe Yılmaz" } }, "ayse");
    expect((await screen.findByRole("link", { name: "Hesap ayarları" })).getAttribute("href")).toBe("/settings/security");
  });

  it("nothing visible: an empty state instead of the list", async () => {
    show({ ...PROFILE, activity: { ...PROFILE.activity, total: 0, days: [], byKind: { push: 0, pull_opened: 0, pull_merged: 0, review: 0, comment: 0, release: 0 } }, recent: [] });
    expect(await screen.findByText("Görebileceğiniz bir etkinlik yok.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "0 katkı, son bir yılda" })).toBeTruthy();
  });

  it("unknown user: not found", async () => {
    show({ status: 404 }, "yok-boyle");
    expect(await screen.findByText("Kullanıcı bulunamadı")).toBeTruthy();
  });
});

describe("ProfileView in English (ADR-084)", () => {
  afterEach(() => syncCurrentLocale("tr"));

  it("tabs, join date, kinds and activity follow the language", async () => {
    nav.search = new URLSearchParams();
    nav.params = { namespace: "mehmet" };
    mockApi({
      "GET /api/v1/auth/session": { status: 200, body: sessionInfo({ role: "USER" }) },
      "GET /api/v1/users/mehmet/profile": { status: 200, body: PROFILE },
      "GET /api/v1/repos": { status: 200, body: REPOS },
    });
    render(
      <LocaleProvider initial="en">
        <SessionProvider>
          <ProfileView />
        </SessionProvider>
      </LocaleProvider>,
    );
    expect(await screen.findByRole("heading", { name: "Mehmet Kaya" })).toBeTruthy();
    expect(screen.getByText(/Joined March 2026/)).toBeTruthy();
    const tabs = screen.getByRole("navigation", { name: "Profile" });
    expect(within(tabs).getByRole("link", { name: "Overview" })).toBeTruthy();
    const kinds = screen.getByRole("list", { name: "By kind" });
    expect(within(kinds).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Push 2", "PR opened 1", "Merge 1", "Review 1", "Comment 1", "Release 0"]);
    expect(screen.getByRole("heading", { name: "Recent activity" })).toBeTruthy();
    const recent = screen.getAllByRole("listitem").filter((li) => li.closest("ol"));
    expect(recent[0]!.textContent).toContain("Pushed to odeme/api mainv1.2.0");
    expect(recent[1]!.textContent).toContain("Merged in odeme/api: #12");
    expect(recent[2]!.textContent).toContain("Approved #3 Tema in odeme/web");
    expect(within(recent[3]!).getByRole("link", { name: "v1.2.0" })).toBeTruthy();
    expect(recent[3]!.textContent).toContain("Published a release in odeme/api: v1.2.0");
  });
});
