import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "@/i18n";
import { syncCurrentLocale } from "@/i18n/dictionaries";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { LabelsView } from "../labels/labels-view";
import { PullView } from "../pull/pull-view";
import { IssueView } from "./[number]/issue-view";
import { IssuesView } from "./issues-view";
import { NewIssueView } from "./new/new-issue";

const nav = vi.hoisted(() => ({
  router: { replace: vi.fn(), push: vi.fn() },
  params: { namespace: "ayse", repo: "demo", number: "4" } as Record<string, string | string[]>,
  search: new URLSearchParams(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => nav.router,
  usePathname: () => "/ayse/demo/issues",
  useParams: () => nav.params,
  useSearchParams: () => nav.search,
}));

beforeEach(() => {
  nav.router.push.mockReset();
  nav.router.replace.mockReset();
  nav.params = { namespace: "ayse", repo: "demo", number: "4" };
  nav.search = new URLSearchParams();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const R = "/api/v1/repos/ayse/demo";
const I = `${R}/issues/4`;
const now = new Date().toISOString();
const XSS = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
const wrap = (ui: ReactNode) => render(<SessionProvider>{ui}</SessionProvider>);
const session = { status: 200, body: sessionInfo({ mfaEnabled: true }) };
const ME = sessionInfo().user.username;
const ALL = ["repository.read", "repository.settings", "comment.create", "issue.create", "issue.triage", "pull_request.create"];
const repo = (permissions: string[] = ALL, extra: object = {}) => ({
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
    access: { role: "MAINTAINER", viaSystemRole: false, permissions, overridePermissions: [] },
    cloneUrls: { https: "http://127.0.0.1:3000/ayse/demo.git", ssh: "ssh://git@git.example:2222/ayse/demo.git" },
    openIssues: 3,
    ...extra,
  },
});
const user = (username: string) => ({ username, displayName: username });
const HATA = { name: "hata", color: "#d73a4a", description: "Bir şey çalışmıyor" };
const SORU = { name: "soru", color: "#d876e3", description: "" };
const LABELS = {
  status: 200,
  body: {
    canManage: true,
    items: [
      { id: "00000000-0000-7000-8000-0000000000l1", ...HATA, openIssues: 2 },
      { id: "00000000-0000-7000-8000-0000000000l2", ...SORU, openIssues: 0 },
    ],
  },
};
const item = (number: number, extra: object = {}) => ({
  number,
  title: `Issue ${number}`,
  state: "open",
  closeReason: null,
  author: user("mehmet"),
  closedBy: null,
  closedAt: null,
  commentCount: 0,
  labels: [],
  assignees: [],
  createdAt: now,
  updatedAt: now,
  ...extra,
});
const viewer = { canEdit: true, canClose: true, canReopen: false, canComment: true, canTriage: true };
const detail = (extra: object = {}) => ({
  ...item(4, { title: XSS, labels: [HATA], commentCount: 1 }),
  body: `# Adımlar\n\n${XSS}\n\nBkz. #7\n\n[tıkla](javascript:alert(3))`,
  assignees: [
    { ...user("zeynep"), active: true },
    { ...user("eski"), active: false },
  ],
  pullRequests: [{ number: 7, title: "Düzeltme", state: "open" }],
  viewer,
  ...extra,
});
const comment = (id: string, body: string, extra: object = {}) => ({
  kind: "comment",
  id,
  author: user("zeynep"),
  body,
  deleted: false,
  createdAt: now,
  editedAt: null,
  viewer: { canEdit: true, canDelete: true },
  ...extra,
});
const event = (id: string, type: string, metadata: object) => ({ kind: "event", id, type, actor: user("mehmet"), metadata, createdAt: now });
const TIMELINE = {
  status: 200,
  body: {
    truncated: false,
    items: [
      event("e1", "labeled", { label: "hata", color: "#d73a4a" }),
      event("e2", "assigned", { user: "zeynep" }),
      comment("00000000-0000-7000-8000-0000000000c1", `Yorum ${XSS}`),
      event("e3", "referenced", { pull: 7 }),
      event("e4", "title_changed", { from: "eski", to: XSS }),
      event("e5", "closed", { reason: "not_planned" }),
      event("e6", "closed_by_pull_request", { pull: 7, reason: "completed" }),
    ],
  },
};
const noScript = () => {
  expect(document.querySelector("script")).toBeNull();
  expect(document.querySelector("img[onerror]")).toBeNull();
  expect(document.querySelector('a[href^="javascript:"]')).toBeNull();
};

describe("IssuesView (layout C: split view)", () => {
  const list = (items: object[], counts = { open: 2, closed: 5 }) => ({ status: 200, body: { items, page: 1, pageSize: 25, total: items.length, counts } });
  const withIssue = (n: number, extra: object = {}) => ({
    [`GET ${R}/issues/${n}`]: { status: 200, body: detail({ number: n, title: `Ayrıntı ${n}`, ...extra }) },
    [`GET ${R}/issues/${n}/timeline`]: TIMELINE,
  });

  it("lists issues on the left and opens the first one on the right; titles are text", async () => {
    nav.search = new URLSearchParams("labels=hata&sort=oldest");
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/labels`]: LABELS,
      [`GET ${R}/issues`]: list([item(4, { title: XSS, labels: [HATA], assignees: [user("zeynep")], commentCount: 3 }), item(2)]),
      ...withIssue(4),
    });
    wrap(<IssuesView />);
    const rows = await screen.findByRole("list", { name: "Issue'lar" });
    expect(within(rows).getAllByRole("listitem")).toHaveLength(2);
    // Rows select an issue in the same view; the first one is selected.
    const first = within(screen.getByTestId("issue-4")).getByRole("link", { name: XSS });
    expect(first.getAttribute("href")).toBe("/ayse/demo/issues?labels=hata&sort=oldest&issue=4");
    expect(first.getAttribute("aria-current")).toBe("true");
    expect(within(screen.getByTestId("issue-2")).getByRole("link").getAttribute("href")).toBe("/ayse/demo/issues?labels=hata&sort=oldest&issue=2");
    const pane = screen.getByRole("region", { name: "Seçili issue" });
    expect((await within(pane).findByTestId("issue-title")).textContent).toContain("Ayrıntı 4");
    expect(within(pane).getByRole("link", { name: "Tam sayfada aç" }).getAttribute("href")).toBe("/ayse/demo/issues/4");
    expect(within(pane).getByRole("complementary", { name: "Issue ayrıntıları" })).toBeTruthy();
    expect(screen.getByLabelText("3 yorum")).toBeTruthy();
    expect(screen.getByLabelText("Atananlar: zeynep")).toBeTruthy();
    expect(screen.getByRole("link", { name: /2 Açık/ }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: /5 Kapalı/ }).getAttribute("href")).toBe("/ayse/demo/issues?state=closed&labels=hata&sort=oldest");
    // The list query carries the filters and the open state; the filter menu removes a chosen label.
    const call = calls.find((c) => c.url.startsWith(`${R}/issues?`))!;
    expect(new URLSearchParams(call.url.split("?")[1]).toString()).toBe("labels=hata&sort=oldest&state=open");
    const filter = screen.getByLabelText("Filtre").closest("details")!;
    expect(within(filter).getAllByRole("link", { name: /hata/ }).some((a) => a.getAttribute("href") === "/ayse/demo/issues?sort=oldest")).toBe(true);
    expect(within(filter).getByRole("link", { name: "Bana atananlar" }).getAttribute("href")).toBe(`/ayse/demo/issues?labels=hata&assignee=${ME}&sort=oldest`);
    expect(screen.getByRole("link", { name: "Yeni issue" }).getAttribute("href")).toBe("/ayse/demo/issues/new");
    expect(screen.getByRole("link", { name: /Filtreleri temizle/ })).toBeTruthy();
    noScript();
  });

  it("a chosen issue opens on the right without reloading the list; on narrow screens a back link returns to the list", async () => {
    nav.search = new URLSearchParams("issue=2&page=1");
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/labels`]: LABELS,
      [`GET ${R}/issues`]: list([item(4), item(2)]),
      ...withIssue(2),
    });
    wrap(<IssuesView />);
    const pane = await screen.findByRole("region", { name: "Seçili issue" });
    expect((await within(pane).findByTestId("issue-title")).textContent).toContain("Ayrıntı 2");
    expect(within(screen.getByTestId("issue-2")).getByRole("link").getAttribute("aria-current")).toBe("true");
    expect(within(pane).getByRole("link", { name: /Listeye dön/ }).getAttribute("href")).toBe("/ayse/demo/issues");
    expect(new URLSearchParams(calls.find((c) => c.url.startsWith(`${R}/issues?`))!.url.split("?")[1]).has("issue")).toBe(false);
    expect(calls.some((c) => c.url === `${R}/issues/4`)).toBe(false);
  });

  it("closing in the right pane reloads the list and the menu counter", async () => {
    nav.search = new URLSearchParams("issue=4");
    let open = [item(4), item(2)];
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/labels`]: LABELS,
      [`GET ${R}/issues`]: () => list(open),
      ...withIssue(4),
      [`POST ${R}/issues/4/close`]: () => {
        open = [item(2)];
        return { status: 200, body: detail({ state: "closed", closeReason: "completed" }) };
      },
    });
    wrap(<IssuesView />);
    const pane = await screen.findByRole("region", { name: "Seçili issue" });
    const form = await within(pane).findByRole("form", { name: "Yorum ekle" });
    fireEvent.click(within(form).getAllByRole("button", { name: /Tamamlandı olarak kapat/ })[0]!);
    await waitFor(() => expect(screen.queryByTestId("issue-4")).toBeNull());
    expect(calls.filter((c) => c.url === R).length).toBeGreaterThan(1);
  });

  it("search goes into the URL; a one-letter query is not sent", async () => {
    nav.search = new URLSearchParams("q=a");
    const calls = mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(), [`GET ${R}/labels`]: LABELS, [`GET ${R}/issues`]: list([]) });
    wrap(<IssuesView />);
    expect(await screen.findByText("Filtreye uyan issue yok.")).toBeTruthy();
    expect(calls.find((c) => c.url.startsWith(`${R}/issues?`))!.url).not.toContain("q=");
    const search = screen.getByRole("searchbox", { name: "Başlıkta ara" });
    fireEvent.change(search, { target: { value: "ödeme" } });
    fireEvent.submit(search.closest("form")!);
    expect(nav.router.push).toHaveBeenCalledWith("/ayse/demo/issues?q=%C3%B6deme");
  });

  it("without issue.create (or archived): no new issue button", async () => {
    mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(["repository.read"]), [`GET ${R}/labels`]: LABELS, [`GET ${R}/issues`]: list([], { open: 0, closed: 0 }) });
    wrap(<IssuesView />);
    expect(await screen.findByText("Açık issue yok.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Yeni issue" })).toBeNull();
  });
});

describe("NewIssueView", () => {
  it("opens an issue with labels and assign-to-me, then goes to it", async () => {
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/labels`]: LABELS,
      [`POST ${R}/issues`]: { status: 201, body: detail({ number: 12 }) },
    });
    wrap(<NewIssueView />);
    const form = await screen.findByRole("form", { name: "Yeni issue" });
    fireEvent.change(within(form).getByLabelText("Başlık"), { target: { value: "  Giriş hatası " } });
    fireEvent.change(within(form).getByLabelText("Açıklama"), { target: { value: "Adımlar" } });
    fireEvent.click(await within(form).findByRole("checkbox", { name: "soru" }));
    fireEvent.click(within(form).getByRole("checkbox", { name: "Bana ata" }));
    fireEvent.submit(form);
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith("/ayse/demo/issues/12"));
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ title: "Giriş hatası", body: "Adımlar", labels: ["soru"], assignees: [ME] });
  });

  it("a reporter without issue.triage sees no labels or assignees; no permission at all is explained", async () => {
    mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(["repository.read", "issue.create"]) });
    wrap(<NewIssueView />);
    await screen.findByRole("form", { name: "Yeni issue" });
    expect(screen.queryByRole("checkbox")).toBeNull();
    cleanup();
    mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(["repository.read"]) });
    wrap(<NewIssueView />);
    expect(await screen.findByText("Bu repoda issue açma yetkiniz yok.")).toBeTruthy();
  });
});

describe("IssueView (layout X)", () => {
  const routes = (d: object = detail(), extra: Record<string, object> = {}) => ({
    "GET /api/v1/auth/session": session,
    [`GET ${R}`]: repo(),
    [`GET ${R}/labels`]: LABELS,
    [`GET ${I}`]: { status: 200, body: d },
    [`GET ${I}/timeline`]: TIMELINE,
    ...extra,
  });

  it("shows title, body, comments and events as text or sanitized Markdown (XSS); #N links stay in the repo", async () => {
    mockApi(routes());
    wrap(<IssueView />);
    expect((await screen.findByTestId("issue-title")).textContent).toContain(XSS);
    expect(screen.getByTestId("issue-state").textContent).toBe("Açık");
    expect(screen.getByRole("heading", { name: "Adımlar" })).toBeTruthy();
    expect(within(screen.getByTestId("issue-body")).getByRole("link", { name: "#7" }).getAttribute("href")).toBe("/ayse/demo/issues/7");
    expect(screen.getByTestId("comment").textContent).toContain("Yorum");
    expect(screen.getByTestId("event-labeled").textContent).toContain("hata");
    expect(screen.getByTestId("event-assigned").textContent).toContain("zeynep kullanıcısını atadı");
    expect(within(screen.getByTestId("event-referenced")).getByRole("link", { name: "#7" }).getAttribute("href")).toBe("/ayse/demo/pull/7");
    expect(screen.getByTestId("event-title_changed").textContent).toContain(XSS);
    expect(screen.getByTestId("event-closed").textContent).toContain("planlanmadı olarak kapattı");
    expect(screen.getByTestId("event-closed_by_pull_request").textContent).toContain("merge edilince tamamlandı olarak kapattı");
    // Right panel: assignees (one without access), labels, linked pull requests.
    expect(within(screen.getByTestId("assignee-eski")).getByText("erişimi yok")).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "Etiketler" })).getByRole("link").getAttribute("href")).toBe("/ayse/demo/issues?labels=hata");
    expect(within(screen.getByRole("list", { name: "Bağlı pull request'ler" })).getByRole("link").getAttribute("href")).toBe("/ayse/demo/pull/7");
    noScript();
  });

  it("closes as not planned; a typed comment is posted first", async () => {
    const calls = mockApi(
      routes(detail(), {
        [`POST ${I}/comments`]: { status: 201, body: comment("00000000-0000-7000-8000-0000000000c9", "son not") },
        [`POST ${I}/close`]: { status: 200, body: detail({ state: "closed", closeReason: "not_planned" }) },
      }),
    );
    wrap(<IssueView />);
    const form = await screen.findByRole("form", { name: "Yorum ekle" });
    fireEvent.change(within(form).getByRole("textbox", { name: "Yorum" }), { target: { value: "son not" } });
    fireEvent.click(within(form).getByRole("button", { name: /Planlanmadı olarak kapat/ }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url === `${I}/close`)).toBe(true));
    const posts = calls.filter((c) => c.method === "POST");
    expect(posts.map((c) => [c.url, c.body])).toEqual([
      [`${I}/comments`, { body: "son not" }],
      [`${I}/close`, { closeReason: "not_planned" }],
    ]);
  });

  it("closed issue: reopen; without triage no label or assignee controls", async () => {
    const calls = mockApi(
      routes(detail({ state: "closed", closeReason: "completed", closedBy: user("mehmet"), closedAt: now, viewer: { ...viewer, canClose: false, canReopen: true, canTriage: false } }), {
        [`POST ${I}/reopen`]: { status: 200, body: detail() },
      }),
    );
    wrap(<IssueView />);
    expect((await screen.findByTestId("issue-state")).textContent).toBe("Kapalı · tamamlandı");
    expect(screen.queryByRole("button", { name: /olarak kapat/ })).toBeNull();
    expect(screen.queryByLabelText("Etiketleri düzenle")).toBeNull();
    expect(screen.queryByRole("button", { name: "zeynep atamasını kaldır" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Yeniden aç" }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST")?.url).toBe(`${I}/reopen`));
  });

  it("triage: toggles a label and removes an assignee with PUT of the full list", async () => {
    const calls = mockApi(
      routes(detail(), {
        [`PUT ${I}/labels`]: { status: 200, body: detail() },
        [`PUT ${I}/assignees`]: { status: 200, body: detail() },
      }),
    );
    wrap(<IssueView />);
    const menu = await screen.findByLabelText("Etiketleri düzenle");
    fireEvent.click(await within(menu.closest("details")!).findByRole("button", { name: /soru/ }));
    await waitFor(() => expect(calls.find((c) => c.method === "PUT" && c.url === `${I}/labels`)?.body).toEqual({ labels: ["hata", "soru"] }));
    fireEvent.click(screen.getByRole("button", { name: "zeynep atamasını kaldır" }));
    await waitFor(() => expect(calls.find((c) => c.method === "PUT" && c.url === `${I}/assignees`)?.body).toEqual({ usernames: ["eski"] }));
  });

  it("an assignee the API refuses is named in the error", async () => {
    mockApi(routes(detail({ assignees: [] }), { [`PUT ${I}/assignees`]: { status: 422, body: { message: "assignee_not_allowed", usernames: [ME] } } }));
    wrap(<IssueView />);
    fireEvent.click(await screen.findByRole("button", { name: "Kendini ata" }));
    expect(await screen.findByText(`Bu kullanıcı atanamaz: repoyu okuyabilen etkin bir kullanıcı olmalı. (${ME})`)).toBeTruthy();
  });

  it("one number per repository: a pull request number opens the pull request page, and back", async () => {
    mockApi(routes(detail(), { [`GET ${I}`]: { status: 404, body: { message: "is_pull_request", redirect: "pull" } } }));
    wrap(<IssueView />);
    await waitFor(() => expect(nav.router.replace).toHaveBeenCalledWith("/ayse/demo/pull/4"));
    cleanup();
    mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(), [`GET ${R}/pulls/4`]: { status: 404, body: { message: "is_issue", redirect: "issue" } } });
    wrap(<PullView tab="conversation" />);
    await waitFor(() => expect(nav.router.replace).toHaveBeenCalledWith("/ayse/demo/issues/4"));
  });

  it("an unknown number is a not-found message", async () => {
    mockApi(routes(detail(), { [`GET ${I}`]: { status: 404, body: { message: "issue_not_found" } } }));
    wrap(<IssueView />);
    expect(await screen.findByText("Issue bulunamadı.")).toBeTruthy();
  });
});

describe("LabelsView", () => {
  it("maintainer: creates a label and adds the missing suggested ones", async () => {
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/labels`]: LABELS,
      [`POST ${R}/labels`]: { status: 201, body: { id: "x", name: "acil", color: "#b60205", description: "", openIssues: 0 } },
      [`POST ${R}/labels/suggested`]: LABELS,
    });
    wrap(<LabelsView />);
    expect(within(await screen.findByTestId("label-row-hata")).getByRole("link", { name: "2 açık issue" }).getAttribute("href")).toBe("/ayse/demo/issues?labels=hata");
    fireEvent.click(screen.getByRole("button", { name: "Önerilen etiketleri ekle" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url === `${R}/labels/suggested`)).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Yeni etiket" }));
    const form = screen.getByRole("form", { name: "Yeni etiket" });
    fireEvent.change(within(form).getByLabelText("Ad"), { target: { value: " acil " } });
    fireEvent.change(within(form).getByLabelText("Renk kodu"), { target: { value: "#B60205" } });
    fireEvent.submit(form);
    await waitFor(() => expect(calls.find((c) => c.method === "POST" && c.url === `${R}/labels`)?.body).toEqual({ name: "acil", color: "#b60205", description: "" }));
  });

  it("a duplicate name is explained; delete asks first", async () => {
    const id = "00000000-0000-7000-8000-0000000000l2";
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/labels`]: LABELS,
      [`PATCH ${R}/labels/${id}`]: { status: 409, body: { message: "label_exists" } },
      [`DELETE ${R}/labels/${id}`]: { status: 204 },
    });
    wrap(<LabelsView />);
    fireEvent.click(await screen.findByRole("button", { name: "soru etiketini düzenle" }));
    const form = screen.getByRole("form", { name: "Etiketi düzenle" });
    fireEvent.change(within(form).getByLabelText("Ad"), { target: { value: "HATA" } });
    fireEvent.submit(form);
    expect(await screen.findByText("Bu adda bir etiket zaten var (büyük/küçük harf fark etmez).")).toBeTruthy();
    fireEvent.click(within(form).getByRole("button", { name: "Vazgeç" }));
    fireEvent.click(await screen.findByRole("button", { name: "soru etiketini sil" }));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Sil" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.url === `${R}/labels/${id}`)).toBe(true));
  });

  it("without repository.settings: read only", async () => {
    mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(["repository.read"]), [`GET ${R}/labels`]: { status: 200, body: { ...LABELS.body, canManage: false } } });
    wrap(<LabelsView />);
    await screen.findByTestId("label-row-hata");
    expect(screen.queryByRole("button", { name: "Yeni etiket" })).toBeNull();
    expect(screen.queryByRole("button", { name: /etiketini sil/ })).toBeNull();
  });
});

describe("in English (ADR-084)", () => {
  const english = (ui: ReactNode) =>
    render(
      <LocaleProvider initial="en">
        <SessionProvider>{ui}</SessionProvider>
      </LocaleProvider>,
    );
  afterEach(() => syncCurrentLocale("tr"));

  it("the issue list with its filters", async () => {
    mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/labels`]: LABELS,
      [`GET ${R}/issues`]: { status: 200, body: { items: [item(4, { commentCount: 1, assignees: [user("zeynep")] })], page: 1, pageSize: 25, total: 1, counts: { open: 1, closed: 5 } } },
      [`GET ${I}`]: { status: 200, body: detail() },
      [`GET ${I}/timeline`]: TIMELINE,
    });
    english(<IssuesView />);
    expect(await screen.findByRole("list", { name: "Issues" })).toBeTruthy();
    expect(screen.getByLabelText("1 comment")).toBeTruthy();
    expect(screen.getByLabelText("Assignees: zeynep")).toBeTruthy();
    expect(screen.getByRole("link", { name: /1 Open/ })).toBeTruthy();
    expect(screen.getByRole("searchbox", { name: "Search titles" })).toBeTruthy();
    expect(within(screen.getByLabelText("Filter").closest("details")!).getByRole("link", { name: "Assigned to me" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "New issue" })).toBeTruthy();
    const pane = screen.getByRole("region", { name: "Selected issue" });
    expect(await within(pane).findByRole("link", { name: "Open full page" })).toBeTruthy();
  });

  it("one issue: state, events with links, side panel", async () => {
    mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(), [`GET ${R}/labels`]: LABELS, [`GET ${I}`]: { status: 200, body: detail() }, [`GET ${I}/timeline`]: TIMELINE });
    english(<IssueView />);
    expect((await screen.findByTestId("issue-state")).textContent).toBe("Open");
    const referenced = screen.getByTestId("event-referenced");
    expect(referenced.textContent).toContain("linked pull request #7, which will close this issue");
    expect(within(referenced).getByRole("link", { name: "#7" }).getAttribute("href")).toBe("/ayse/demo/pull/7");
    expect(screen.getByTestId("event-closed_by_pull_request").textContent).toContain("closed this as completed when pull request #7 was merged");
    expect(within(screen.getByTestId("assignee-eski")).getByText("no access")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Linked pull requests" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Close as completed" }).length).toBeGreaterThan(0);
    expect(screen.getByRole("form", { name: "Add a comment" })).toBeTruthy();
  });

  it("the new issue form", async () => {
    mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(), [`GET ${R}/labels`]: LABELS });
    english(<NewIssueView />);
    const form = await screen.findByRole("form", { name: "New issue" });
    expect(within(form).getByLabelText("Title")).toBeTruthy();
    expect(within(form).getByText(/links to that person and notifies them/)).toBeTruthy();
    expect(within(form).getByText("@username")).toBeTruthy();
    expect(within(form).getByRole("button", { name: "Create issue" })).toBeTruthy();
    expect(within(form).getByLabelText("Assign to me")).toBeTruthy();
  });

  it("labels", async () => {
    mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(), [`GET ${R}/labels`]: LABELS });
    english(<LabelsView />);
    expect(within(await screen.findByTestId("label-row-hata")).getByRole("link", { name: "2 open issues" })).toBeTruthy();
    expect(screen.getByText("2 labels")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete label hata" }));
    expect(screen.getByText('Delete "hata"? It is removed from 2 open issues; its name stays in timelines.')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New label" }));
    const form = screen.getByRole("form", { name: "New label" });
    expect(within(form).getByLabelText("Color code")).toBeTruthy();
    expect(within(form).getByRole("button", { name: "Create label" })).toBeTruthy();
  });
});
