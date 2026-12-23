import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "@/i18n";
import { syncCurrentLocale } from "@/i18n/dictionaries";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { CompareView } from "../compare/compare-view";
import { PullsView } from "../pulls/pulls-view";
import { PullView } from "./pull-view";

const nav = vi.hoisted(() => ({
  router: { replace: vi.fn(), push: vi.fn() },
  params: { namespace: "ayse", repo: "demo", number: "7" } as Record<string, string | string[]>,
  search: new URLSearchParams(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => nav.router,
  usePathname: () => "/ayse/demo/pull/7",
  useParams: () => nav.params,
  useSearchParams: () => nav.search,
}));

beforeEach(() => {
  nav.router.push.mockReset();
  nav.params = { namespace: "ayse", repo: "demo", number: "7" };
  nav.search = new URLSearchParams();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const R = "/api/v1/repos/ayse/demo";
const P = `${R}/pulls/7`;
const A = "a".repeat(40);
const B = "b".repeat(40);
const now = new Date().toISOString();
const XSS = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
const wrap = (ui: ReactNode) => render(<SessionProvider>{ui}</SessionProvider>);
const session = { status: 200, body: sessionInfo({ mfaEnabled: true }) };
const ALL = ["repository.read", "repository.push", "comment.create", "pull_request.create", "review.approve", "pull_request.merge"];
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
    access: { role: "OWNER", viaSystemRole: false, permissions, overridePermissions: [] },
    cloneUrls: { https: "http://127.0.0.1:3000/ayse/demo.git", ssh: "ssh://git@git.example:2222/ayse/demo.git" },
    ...extra,
  },
});
const user = (username: string) => ({ username, displayName: username });
const NO_REQUIREMENTS = { patterns: [], requiredApprovals: 0, approvals: [], changesRequestedBy: [], pendingRequired: [], mergeMinRole: null, requiredChecks: [], missingChecks: [], codeOwners: null, satisfied: true };
const viewer = { canEdit: true, canClose: true, canReopen: false, canMerge: true, canComment: true, canRequestReviewers: true, canReview: true, canApprove: false, canManageReviews: false };
const pull = (extra: object = {}) => ({
  number: 7,
  title: XSS,
  body: `# Başlık\n\n${XSS}\n\n[tıkla](javascript:alert(3))`,
  state: "open",
  isDraft: false,
  author: user("mehmet"),
  source: "feature/x",
  target: "main",
  headOid: B,
  baseOid: A,
  mergeMethod: null,
  mergeCommitOid: null,
  mergedBy: null,
  mergedAt: null,
  closedAt: null,
  createdAt: now,
  updatedAt: now,
  sourceExists: true,
  targetExists: true,
  commitCount: 2,
  mergeability: { status: "mergeable", reason: null, conflicts: [], requirements: NO_REQUIREMENTS },
  reviewers: [{ user: user("zeynep"), requestedBy: user("mehmet"), requestedAt: now, required: false, codeOwner: false, verdict: null, verdictCommitOid: null }],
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
const TIMELINE = {
  status: 200,
  body: {
    truncated: false,
    items: [
      { kind: "event", id: "e1", type: "opened", actor: user("mehmet"), metadata: {}, createdAt: now },
      { kind: "event", id: "e2", type: "pushed", actor: user("mehmet"), metadata: { before: A, after: B, forced: true }, createdAt: now },
      comment("00000000-0000-7000-8000-0000000000c1", `Yorum ${XSS}`),
      comment("00000000-0000-7000-8000-0000000000c2", "", { deleted: true, viewer: { canEdit: false, canDelete: false } }),
      { kind: "event", id: "e3", type: "title_changed", actor: user("mehmet"), metadata: { from: "eski", to: XSS }, createdAt: now },
    ],
  },
};
const noScript = () => {
  expect(document.querySelector("script")).toBeNull();
  expect(document.querySelector("img[onerror]")).toBeNull();
  expect(document.querySelector('a[href^="javascript:"]')).toBeNull();
};

describe("PullsView", () => {
  it("lists pull requests with state, branches and counts; titles are text", async () => {
    mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/pulls`]: {
        status: 200,
        body: {
          items: [
            { ...pull(), body: undefined },
            { ...pull({ number: 6, title: "Taslak iş", isDraft: true }), body: undefined },
          ],
          page: 1,
          pageSize: 25,
          total: 2,
          counts: { open: 2, closed: 5 },
        },
      },
    });
    wrap(<PullsView />);
    const row = await screen.findByTestId("pull-7");
    expect(within(row).getByRole("link", { name: XSS }).getAttribute("href")).toBe("/ayse/demo/pull/7");
    expect(row.textContent).toContain("feature/x → main");
    expect(within(screen.getByTestId("pull-6")).getByText("Taslak", { selector: "span" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /5 Kapalı/ }).getAttribute("href")).toBe("/ayse/demo/pulls?state=closed");
    expect(screen.getByRole("link", { name: "Yeni pull request" }).getAttribute("href")).toBe("/ayse/demo/compare");
    noScript();
  });

  it("REPORTER: no new pull request button; empty list message", async () => {
    nav.search = new URLSearchParams({ state: "closed" });
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(["repository.read", "comment.create"]),
      [`GET ${R}/pulls`]: { status: 200, body: { items: [], page: 1, pageSize: 25, total: 0, counts: { open: 0, closed: 0 } } },
    });
    wrap(<PullsView />);
    expect(await screen.findByText("Kapalı pull request yok.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Yeni pull request" })).toBeNull();
    expect(new URL(calls.find((c) => c.url.startsWith(`${R}/pulls`))!.url, "http://x").searchParams.get("state")).toBe("closed");
  });
});

describe("PullView", () => {
  const routes = (detail: object = pull(), extra: Record<string, object> = {}) => ({
    "GET /api/v1/auth/session": session,
    [`GET ${R}`]: repo(),
    [`GET ${P}`]: { status: 200, body: detail },
    [`GET ${P}/timeline`]: TIMELINE,
    ...extra,
  });

  it("shows title, body, comments and events as text or sanitized Markdown (XSS)", async () => {
    mockApi(routes());
    wrap(<PullView tab="conversation" />);
    expect((await screen.findByTestId("pull-title")).textContent).toContain(XSS);
    expect(screen.getByRole("heading", { name: "Başlık" })).toBeTruthy();
    await screen.findAllByTestId("comment");
    expect(screen.getByTestId("comment").textContent).toContain("Yorum");
    expect(screen.getByTestId("comment-deleted").textContent).toBe("Bu yorum silindi.");
    expect(screen.getByTestId("event-pushed").textContent).toContain(`zorla güncelledi (force push): ${A.slice(0, 7)} → ${B.slice(0, 7)}`);
    expect(screen.getByTestId("event-title_changed").textContent).toContain(XSS);
    expect(screen.getByText("Çakışma yok; bu dal merge edilebilir.")).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "İnceleyenler" })).getByText("zeynep")).toBeTruthy();
    noScript();
  });

  it("merges with the chosen method, the head the user saw and an edited message", async () => {
    const calls = mockApi(routes(pull(), { [`POST ${P}/merge`]: { status: 200, body: pull({ state: "merged" }) } }));
    wrap(<PullView tab="conversation" />);
    const form = await screen.findByRole("form", { name: "Merge" });
    fireEvent.click(within(form).getByLabelText("Squash ve merge"));
    fireEvent.change(within(form).getByLabelText("Commit mesajı"), { target: { value: "Özel mesaj" } });
    fireEvent.submit(form);
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url === `${P}/merge`)).toBe(true));
    expect(calls.find((c) => c.url === `${P}/merge`)!.body).toEqual({ method: "squash", expectedHeadOid: B, message: "Özel mesaj" });
  });

  it("a merge refused because the head moved says so", async () => {
    mockApi(routes(pull(), { [`POST ${P}/merge`]: { status: 409, body: { message: "head_changed" } } }));
    wrap(<PullView tab="conversation" />);
    fireEvent.submit(await screen.findByRole("form", { name: "Merge" }));
    expect(await screen.findByText(/Pull request bu arada güncellendi/)).toBeTruthy();
  });

  it("conflicts list the files and offer no merge button; drafts can be marked ready", async () => {
    const calls = mockApi(
      routes(pull({ isDraft: true, mergeability: { status: "conflict", reason: null, conflicts: ["a.txt", "<b>x</b>.txt"], requirements: NO_REQUIREMENTS } }), {
        [`PATCH ${P}`]: { status: 200, body: pull() },
      }),
    );
    wrap(<PullView tab="conversation" />);
    const files = await screen.findByRole("list", { name: "Çakışan dosyalar" });
    expect(within(files).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["a.txt", "<b>x</b>.txt"]);
    expect(screen.queryByRole("form", { name: "Merge" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "İncelemeye hazır olarak işaretle" }));
    await waitFor(() => expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ draft: false }));
  });

  it("without merge permission: no merge form, no close; a REPORTER still comments", async () => {
    const calls = mockApi(
      routes(pull({ viewer: { ...viewer, canEdit: false, canClose: false, canMerge: false, canRequestReviewers: false } }), {
        [`POST ${P}/comments`]: { status: 201, body: comment("00000000-0000-7000-8000-0000000000c3", "x") },
      }),
    );
    wrap(<PullView tab="conversation" />);
    expect(await screen.findByText("Merge etme yetkiniz yok.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /kapat/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Ekle" })).toBeNull();
    expect(screen.queryByLabelText("Başlığı düzenle")).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Yorum" }), { target: { value: "Güzel **iş**" } });
    fireEvent.submit(screen.getByRole("form", { name: "Yorum ekle" }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST" && c.url === `${P}/comments`)?.body).toEqual({ body: "Güzel **iş**" }));
  });

  it("deletes a comment after confirmation; removes a reviewer with PUT of the remaining list", async () => {
    const id = "00000000-0000-7000-8000-0000000000c1";
    const calls = mockApi(
      routes(pull(), {
        [`DELETE ${P}/comments/${id}`]: { status: 204 },
        [`PUT ${P}/reviewers`]: { status: 200, body: [] },
      }),
    );
    wrap(<PullView tab="conversation" />);
    fireEvent.click(await screen.findByRole("button", { name: "Yorumu sil" }));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Sil" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.url === `${P}/comments/${id}`)).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "zeynep inceleyenlerden çıkar" }));
    await waitFor(() => expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ usernames: [], required: [] }));
  });

  it("merged: deletes the source branch only at the merged head, or restores it", async () => {
    const calls = mockApi(
      routes(pull({ state: "merged", mergedBy: user("ayse"), mergedAt: now, mergeability: null, viewer: { ...viewer, canClose: false, canMerge: false } }), {
        [`DELETE ${R}/branches/feature/x`]: { status: 204 },
      }),
    );
    wrap(<PullView tab="conversation" />);
    expect((await screen.findByTestId("merge-status")).textContent).toContain("Pull request merge edildi.");
    fireEvent.click(screen.getByRole("button", { name: "Dalı sil" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE")).toBe(true));
    expect(calls.find((c) => c.method === "DELETE")!.url).toBe(`${R}/branches/feature/x?expectedOid=${B}`);

    cleanup();
    const again = mockApi(
      routes(pull({ state: "merged", sourceExists: false, mergedBy: user("ayse"), mergedAt: now, mergeability: null }), {
        [`POST ${R}/branches`]: { status: 201, body: {} },
      }),
    );
    wrap(<PullView tab="conversation" />);
    fireEvent.click(await screen.findByRole("button", { name: "Dalı geri yükle" }));
    await waitFor(() => expect(again.find((c) => c.method === "POST")?.body).toEqual({ name: "feature/x", from: B }));
  });

  it("commits tab: commit messages are text; files tab shows the diff", async () => {
    mockApi(
      routes(pull(), {
        [`GET ${P}/commits`]: {
          status: 200,
          body: {
            truncated: false,
            commits: [{ oid: B, parents: [A], subject: XSS, authorName: "M", authorEmail: "m@example.test", authoredAt: now, committerName: "M", committerEmail: "m@example.test", committedAt: now }],
          },
        },
      }),
    );
    wrap(<PullView tab="commits" />);
    expect(await screen.findByText(XSS)).toBeTruthy();
    noScript();
  });

  it("an unknown number is a not-found message", async () => {
    mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(), [`GET ${P}`]: { status: 404, body: { message: "pull_request_not_found" } } });
    wrap(<PullView tab="conversation" />);
    expect(await screen.findByText("Pull request bulunamadı.")).toBeTruthy();
  });
});

describe("Reviews (P7-09)", () => {
  const routes = (detail: object = pull(), extra: Record<string, object> = {}) => ({
    "GET /api/v1/auth/session": session,
    [`GET ${R}`]: repo(),
    [`GET ${P}`]: { status: 200, body: detail },
    [`GET ${P}/timeline`]: TIMELINE,
    ...extra,
  });
  const FILE = `src/${XSS}.ts`;
  const files = {
    status: 200,
    body: {
      baseOid: A,
      headOid: B,
      diff: {
        fileCount: 1,
        additions: 1,
        deletions: 1,
        truncated: false,
        files: [
          {
            status: "modified",
            oldPath: FILE,
            newPath: FILE,
            oldMode: "100644",
            newMode: "100644",
            similarity: null,
            additions: 1,
            deletions: 1,
            binary: false,
            collapsed: null,
            hunks: [
              {
                header: "@@ -1,3 +1,3 @@",
                lines: [
                  { kind: "context", oldLine: 1, newLine: 1, text: "bir" },
                  { kind: "delete", oldLine: 2, newLine: null, text: "iki" },
                  { kind: "add", oldLine: null, newLine: 2, text: "İKİ" },
                  { kind: "context", oldLine: 3, newLine: 3, text: "üç" },
                ],
              },
            ],
          },
        ],
      },
    },
  };
  const lc = (id: string, body: string, extra: object = {}) => ({
    id,
    author: user("zeynep"),
    body,
    deleted: false,
    createdAt: now,
    editedAt: null,
    viewer: { canEdit: false, canDelete: false },
    ...extra,
  });
  const thread = (id: string, extra: object = {}) => ({
    id,
    reviewId: "r1",
    path: FILE,
    side: "new",
    originalLine: 2,
    line: 2,
    outdated: false,
    commitOid: B,
    diffHunk: ` bir\n-iki\n+${XSS}`,
    resolved: false,
    resolvedBy: null,
    comments: [lc(`${id}-c1`, `Satır yorumu ${XSS}`)],
    viewer: { canReply: true, canResolve: true },
    ...extra,
  });
  const threads = (list: object[]) => ({ status: 200, body: { threads: list } });

  it("files tab: threads under their line as text; drafts collect and go out in one review on the shown head", async () => {
    const calls = mockApi(
      routes(pull({ viewer: { ...viewer, canEdit: false, canApprove: true } }), {
        [`GET ${P}/files`]: files,
        [`GET ${P}/threads`]: threads([thread("t1"), thread("t2", { outdated: true, line: null })]),
        [`POST ${P}/reviews`]: { status: 201, body: {} },
      }),
    );
    wrap(<PullView tab="files" />);
    const shown = await screen.findByTestId("review-thread");
    expect(shown.textContent).toContain("Satır yorumu");
    expect(screen.getAllByTestId("review-thread")).toHaveLength(1);
    expect(screen.getByText(/1 konuşma artık güncel farkta olmayan/)).toBeTruthy();
    noScript();

    fireEvent.click(screen.getByRole("button", { name: `${FILE} eski 2. satıra yorum ekle`, hidden: true }));
    const forms = screen.getAllByRole("form", { name: "Satır yorumu" });
    expect(forms).toHaveLength(1);
    fireEvent.change(within(forms[0]!).getByRole("textbox"), { target: { value: "eski satır neden gitti?" } });
    fireEvent.submit(forms[0]!);
    expect(await screen.findByTestId("draft-comment")).toBeTruthy();
    expect(screen.getByTestId("review-bar").textContent).toContain("1 bekleyen satır yorumu");

    fireEvent.click(screen.getByRole("button", { name: "İncelemeyi tamamla (1)" }));
    const form = screen.getByRole("form", { name: "İncelemeyi gönder" });
    fireEvent.click(within(form).getByRole("radio", { name: /Onayla/ }));
    fireEvent.change(within(form).getByRole("textbox", { name: "İnceleme özeti" }), { target: { value: "Güzel" } });
    fireEvent.submit(form);
    expect(await screen.findByText("Pull request'i onayladınız.")).toBeTruthy();
    const posted = calls.find((c) => c.method === "POST" && c.url === `${P}/reviews`)?.body as { comments: Array<{ side: string; line: number }> };
    expect(posted).toEqual({ action: "approve", body: "Güzel", expectedHeadOid: B, comments: [expect.objectContaining({ body: "eski satır neden gitti?", path: FILE })] });
    expect(posted.comments[0]).toMatchObject({ side: "old", line: 2 });
    expect(screen.queryByTestId("draft-comment")).toBeNull();
  });

  it("files tab: the author cannot pick approve; a line that left the diff is named", async () => {
    mockApi(
      routes(pull(), {
        [`GET ${P}/files`]: files,
        [`GET ${P}/threads`]: threads([]),
        [`POST ${P}/reviews`]: { status: 422, body: { message: "line_not_in_diff", index: 0 } },
      }),
    );
    wrap(<PullView tab="files" />);
    fireEvent.click(await screen.findByRole("button", { name: `${FILE} yeni 2. satıra yorum ekle`, hidden: true }));
    const draft = screen.getByRole("form", { name: "Satır yorumu" });
    fireEvent.change(within(draft).getByRole("textbox"), { target: { value: "x" } });
    fireEvent.submit(draft);
    fireEvent.click(await screen.findByRole("button", { name: "İncelemeyi tamamla (1)" }));
    const form = screen.getByRole("form", { name: "İncelemeyi gönder" });
    expect((within(form).getByRole("radio", { name: /Onayla/ }) as HTMLInputElement).disabled).toBe(true);
    expect((within(form).getByRole("radio", { name: /Değişiklik iste/ }) as HTMLInputElement).disabled).toBe(true);
    expect(form.textContent).toContain("Kendi pull request'inizi onaylayamaz");
    fireEvent.submit(form);
    expect((await screen.findByRole("alert")).textContent).toBe(`${FILE} 2. satır artık güncel farkta yok; o yorumu silip yeniden ekleyin.`);
    expect(screen.getByTestId("draft-comment")).toBeTruthy();
  });

  it("files tab: the file header names its code owners as text, approved ones ticked (P21-06)", async () => {
    const owners = {
      status: 200,
      body: { source: { path: ".tayyar/CODEOWNERS", commit: A }, files: [{ path: FILE, owners: [{ username: "ali", approved: true }, { username: XSS, approved: false }] }], truncated: false },
    };
    mockApi(routes(pull(), { [`GET ${P}/files`]: files, [`GET ${P}/threads`]: threads([]), [`GET ${P}/code-owners`]: owners }));
    wrap(<PullView tab="files" />);
    const label = await screen.findByTestId("file-owners");
    expect(label.textContent).toBe(`Kod sahibi:ali${XSS}`);
    expect(within(label).getByRole("img", { name: "onayladı" })).toBeTruthy();
    noScript();
  });

  it("files tab: without CODEOWNERS or with an error, no owner label", async () => {
    mockApi(routes(pull(), { [`GET ${P}/files`]: files, [`GET ${P}/threads`]: threads([]), [`GET ${P}/code-owners`]: { status: 200, body: { source: null, files: [], truncated: false } } }));
    wrap(<PullView tab="files" />);
    await screen.findByTestId("diff");
    expect(screen.queryByTestId("file-owners")).toBeNull();
  });

  it("files tab: without comment.create no + and no review bar", async () => {
    mockApi(routes(pull({ viewer: { ...viewer, canReview: false, canComment: false } }), { [`GET ${P}/files`]: files, [`GET ${P}/threads`]: threads([]) }));
    wrap(<PullView tab="files" />);
    await screen.findByTestId("diff");
    expect(screen.queryByRole("button", { name: /satıra yorum ekle/, hidden: true })).toBeNull();
    expect(screen.queryByTestId("review-bar")).toBeNull();
  });

  it("conversation: reviews with summary, snippet and dismissal; dismiss, reply and resolve call the API", async () => {
    const review = (id: string, state: string, extra: object = {}) => ({
      kind: "review",
      id,
      reviewer: user("zeynep"),
      state,
      body: "",
      commitOid: B,
      submittedAt: now,
      dismissal: null,
      viewer: { canDismiss: false },
      threads: [],
      ...extra,
    });
    vi.spyOn(window, "prompt").mockReturnValue("Konuşuldu");
    const calls = mockApi(
      routes(pull(), {
        [`GET ${P}/timeline`]: {
          status: 200,
          body: {
            truncated: false,
            items: [
              review("r1", "changes_requested", { body: `Özet ${XSS}`, viewer: { canDismiss: true }, threads: [thread("t1")] }),
              review("r2", "dismissed", { dismissal: { by: null, reason: "stale", at: now } }),
              review("r3", "approved", { reviewer: user("ali") }),
            ],
          },
        },
        [`POST ${P}/reviews/r1/dismiss`]: { status: 200, body: {} },
        [`POST ${P}/threads/t1/replies`]: { status: 201, body: {} },
        [`PUT ${P}/threads/t1/resolution`]: { status: 200, body: {} },
      }),
    );
    wrap(<PullView tab="conversation" />);
    const changes = await screen.findByTestId("review-changes_requested");
    expect(changes.textContent).toContain("zeynep değişiklik istedi");
    expect(changes.textContent).toContain("Özet");
    expect(within(changes).getByTestId("thread-snippet").textContent).toContain(`+${XSS}`);
    expect(screen.getByTestId("review-dismissed").textContent).toContain("yeni push geldiği için düşürüldü");
    expect(screen.getByTestId("review-approved").textContent).toContain("ali onayladı");
    expect(within(screen.getByTestId("review-approved")).queryByRole("button", { name: "Düşür" })).toBeNull();
    noScript();

    fireEvent.click(within(changes).getByRole("button", { name: "Yanıt yaz…" }));
    fireEvent.change(within(changes).getByRole("textbox", { name: "Yanıt" }), { target: { value: "Düzelttim" } });
    fireEvent.submit(within(changes).getByRole("form", { name: "Yanıtla" }));
    await waitFor(() => expect(calls.find((c) => c.url === `${P}/threads/t1/replies`)?.body).toEqual({ body: "Düzelttim" }));
    fireEvent.click(within(changes).getByRole("button", { name: "Çözüldü olarak işaretle" }));
    await waitFor(() => expect(calls.find((c) => c.url === `${P}/threads/t1/resolution`)?.body).toEqual({ resolved: true }));
    fireEvent.click(within(changes).getByRole("button", { name: "Düşür" }));
    await waitFor(() => expect(calls.find((c) => c.url === `${P}/reviews/r1/dismiss`)?.body).toEqual({ message: "Konuşuldu" }));
  });

  it("reviewers: verdicts, required marks and who may loosen them; unasked reviewers cannot be removed", async () => {
    const reviewers = [
      { user: user("zeynep"), requestedBy: user("mehmet"), requestedAt: now, required: true, verdict: "approved", verdictCommitOid: B },
      { user: user("ali"), requestedBy: user("mehmet"), requestedAt: now, required: false, verdict: null, verdictCommitOid: null },
      { user: user("veli"), requestedBy: null, requestedAt: null, required: false, verdict: "changes_requested", verdictCommitOid: B },
    ];
    const calls = mockApi(routes(pull({ reviewers }), { [`PUT ${P}/reviewers`]: { status: 200, body: [] } }));
    const { unmount } = wrap(<PullView tab="conversation" />);
    const zeynep = await screen.findByTestId("reviewer-zeynep");
    expect(zeynep.textContent).toContain("zorunlu");
    expect(within(zeynep).getByLabelText("onayladı")).toBeTruthy();
    expect(within(zeynep).queryByRole("button")).toBeNull();
    expect(within(screen.getByTestId("reviewer-ali")).getByLabelText("bekleniyor")).toBeTruthy();
    const veli = screen.getByTestId("reviewer-veli");
    expect(within(veli).getByLabelText("değişiklik istedi")).toBeTruthy();
    expect(within(veli).queryByRole("button")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "ali zorunlu yap" }));
    await waitFor(() => expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ usernames: ["zeynep", "ali"], required: ["zeynep", "ali"] }));
    unmount();

    const calls2 = mockApi(routes(pull({ reviewers, viewer: { ...viewer, canManageReviews: true } }), { [`PUT ${P}/reviewers`]: { status: 200, body: [] } }));
    wrap(<PullView tab="conversation" />);
    fireEvent.click(await screen.findByRole("button", { name: "zeynep zorunluluğunu kaldır" }));
    await waitFor(() => expect(calls2.find((c) => c.method === "PUT")?.body).toEqual({ usernames: ["zeynep", "ali"], required: [] }));
  });

  it("merge box: unmet requirements block the merge and are listed", async () => {
    const requirements = { patterns: ["main"], requiredApprovals: 2, approvals: ["ali"], changesRequestedBy: ["veli"], pendingRequired: ["zeynep"], mergeMinRole: "DEVELOPER", requiredChecks: [{ context: "ci/build", state: "failure" }, { context: "ci/lint", state: null }, { context: "ci/test", state: "success" }], missingChecks: ["ci/build", "ci/lint"], satisfied: false };
    mockApi(routes(pull({ mergeability: { status: "blocked", reason: "requirements", conflicts: [], requirements } })));
    wrap(<PullView tab="conversation" />);
    const box = await screen.findByTestId("merge-box");
    expect(box.textContent).toContain("Dal koruma kuralının istediği incelemeler veya kontroller henüz tamamlanmadı.");
    const list = within(box).getByRole("list", { name: "Merge gereksinimleri" });
    expect(list.textContent).toContain("1/2 onay (ali)");
    expect(list.textContent).toContain("Değişiklik isteyen: veli");
    expect(list.textContent).toContain("Zorunlu inceleyen onayı bekleniyor: zeynep");
    expect(list.textContent).toContain("Kontrol ci/build: başarısız");
    expect(list.textContent).toContain("Kontrol ci/lint: henüz çalışmadı");
    expect(list.textContent).toContain("Kontrol ci/test: başarılı");
    expect(screen.queryByRole("form", { name: "Merge" })).toBeNull();
  });

  it("code owners: pending groups in the merge box, the reviewer label and the timeline event are text (P21-06)", async () => {
    const requirements = { ...NO_REQUIREMENTS, patterns: ["main"], codeOwners: { pending: [{ owners: ["ali", XSS], files: 7, sample: [`src/${XSS}.ts`, "b.css"] }], unavailable: null }, satisfied: false };
    const reviewers = [{ user: user("ali"), requestedBy: user("mehmet"), requestedAt: now, required: false, codeOwner: true, verdict: null, verdictCommitOid: null }];
    const timeline = { status: 200, body: { truncated: false, items: [{ kind: "event", id: "e9", type: "code_owners_requested", actor: null, metadata: { reviewers: ["ali", XSS] }, createdAt: now }] } };
    mockApi({ ...routes(pull({ reviewers, mergeability: { status: "blocked", reason: "requirements", conflicts: [], requirements } })), [`GET ${P}/timeline`]: timeline });
    wrap(<PullView tab="conversation" />);
    const list = within(await screen.findByTestId("merge-box")).getByRole("list", { name: "Merge gereksinimleri" });
    expect(within(list).getByTestId("code-owner-pending").textContent).toBe(`Kod sahibi onayı bekleniyor: ali veya ${XSS} (7 dosya: src/${XSS}.ts, b.css …)`);
    expect(screen.getByTestId("reviewer-ali").textContent).toContain("kod sahibi");
    expect((await screen.findByTestId("event-code_owners_requested")).textContent).toContain(`Tayyar kod sahiplerinden inceleme istedi: ali, ${XSS}`);
    noScript();
  });

  it("code owners: too many files blocks with a reason; all approved is a tick", async () => {
    const blocked = { ...NO_REQUIREMENTS, patterns: ["main"], codeOwners: { pending: [], unavailable: "too_many_files" }, satisfied: false };
    mockApi(routes(pull({ mergeability: { status: "blocked", reason: "requirements", conflicts: [], requirements: blocked } })));
    wrap(<PullView tab="conversation" />);
    expect((await screen.findByTestId("merge-box")).textContent).toContain("Kod sahipleri denetlenemedi: değişen dosya sayısı sınırı aşıyor.");
    cleanup();
    const met = { ...NO_REQUIREMENTS, patterns: ["main"], codeOwners: { pending: [], unavailable: null } };
    mockApi(routes(pull({ mergeability: { status: "mergeable", reason: null, conflicts: [], requirements: met } })));
    wrap(<PullView tab="conversation" />);
    expect((await screen.findByTestId("merge-box")).textContent).toContain("Kod sahipleri onayladı");
  });

  it("merge box: a merge role above the viewer's is explained", async () => {
    const requirements = { ...NO_REQUIREMENTS, patterns: ["main"], mergeMinRole: "MAINTAINER" };
    mockApi(routes(pull({ mergeability: { status: "mergeable", reason: null, conflicts: [], requirements }, viewer: { ...viewer, canMerge: false } })));
    wrap(<PullView tab="conversation" />);
    expect((await screen.findByTestId("merge-box")).textContent).toContain("Bu dala yalnızca Bakımcı ve üstü merge edebilir.");
  });

  describe("code suggestions (P20-06, P20-07)", () => {
    const SUG = "00000000-0000-7000-8000-0000000000d1";
    const SUG2 = "00000000-0000-7000-8000-0000000000d2";
    const open = { state: "open", applied: null, viewer: { canApply: true } };
    const withSuggestion = (id: string, comment: string, lines: string, suggestion: object = open, extra: object = {}) =>
      thread(id, { comments: [lc(comment, `Şöyle olsun:\n\`\`\`suggestion\n${lines}\n\`\`\`\nsonra ${XSS}`, { suggestion })], ...extra });

    it("Shift+click selects a range in one hunk; Öneri ekle puts its lines in a block; the review sends startLine", async () => {
      const calls = mockApi(routes(pull({ viewer: { ...viewer, canEdit: false } }), { [`GET ${P}/files`]: files, [`GET ${P}/threads`]: threads([]), [`POST ${P}/reviews`]: { status: 201, body: {} } }));
      wrap(<PullView tab="files" />);
      fireEvent.click(await screen.findByRole("button", { name: `${FILE} yeni 1. satıra yorum ekle`, hidden: true }));
      expect(screen.getByTestId("comment-target").textContent).toContain("Yeni 1. satır");
      fireEvent.click(screen.getByRole("button", { name: `${FILE} yeni 3. satıra yorum ekle`, hidden: true }), { shiftKey: true });
      expect(screen.getByTestId("comment-target").textContent).toBe("Yeni 1–3. satırlar");
      expect(document.querySelectorAll("tr[data-selected]")).toHaveLength(3);
      // the other side does not extend: a new single-line comment there
      const form = screen.getByRole("form", { name: "Satır yorumu" });
      fireEvent.click(within(form).getByRole("button", { name: "Öneri ekle" }));
      expect((within(form).getByRole("textbox") as HTMLTextAreaElement).value).toBe("\`\`\`suggestion\nbir\nİKİ\nüç\n\`\`\`\n");
      fireEvent.submit(form);
      expect((await screen.findByTestId("draft-comment")).textContent).toContain("1–3. satırlar");
      fireEvent.click(screen.getByRole("button", { name: "İncelemeyi tamamla (1)" }));
      fireEvent.submit(screen.getByRole("form", { name: "İncelemeyi gönder" }));
      await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url === `${P}/reviews`)).toBe(true));
      const posted = calls.find((c) => c.method === "POST" && c.url === `${P}/reviews`)?.body as { comments: object[] };
      expect(posted.comments[0]).toMatchObject({ side: "new", startLine: 1, line: 3 });

      // from the keyboard: Shift+Enter on a "+" extends too
      fireEvent.click(screen.getByRole("button", { name: `${FILE} yeni 2. satıra yorum ekle`, hidden: true }));
      fireEvent.keyDown(screen.getByRole("button", { name: `${FILE} yeni 3. satıra yorum ekle`, hidden: true }), { key: "Enter", shiftKey: true });
      expect(screen.getByTestId("comment-target").textContent).toBe("Yeni 2–3. satırlar");
      // Shift on the old side starts afresh; no suggestions there
      fireEvent.click(screen.getByRole("button", { name: `${FILE} eski 2. satıra yorum ekle`, hidden: true }), { shiftKey: true });
      expect(screen.getByTestId("comment-target").textContent).toContain("Eski 2. satır");
      expect(within(screen.getByRole("form", { name: "Satır yorumu" })).queryByRole("button", { name: "Öneri ekle" })).toBeNull();
    });

    it("a suggestion box shows the replaced and new lines as text and applies on the shown head", async () => {
      const calls = mockApi(
        routes(pull(), {
          [`GET ${P}/files`]: files,
          [`GET ${P}/threads`]: threads([withSuggestion("t1", SUG, `${XSS}</code>`)]),
          [`POST ${P}/suggestions/apply`]: { status: 201, body: { commit: A, applied: 1 } },
        }),
      );
      wrap(<PullView tab="files" />);
      const box = await screen.findByTestId("suggestion");
      expect(box.textContent).toContain(`−${XSS}`);
      expect(box.textContent).toContain(`+${XSS}</code>`);
      noScript();
      expect(screen.getByTestId("review-thread").textContent).toContain("Şöyle olsun:");
      expect(screen.getByTestId("review-thread").textContent).not.toContain("\`\`\`suggestion");
      fireEvent.click(within(box).getByRole("button", { name: "Öneriyi uygula" }));
      const commit = within(box).getByRole("form", { name: "Öneri commit mesajı" });
      expect((within(commit).getByRole("textbox", { name: "Commit mesajı" }) as HTMLInputElement).value).toBe("Öneri uygulandı");
      fireEvent.submit(commit);
      await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url === `${P}/suggestions/apply`)).toBe(true));
      expect(calls.find((c) => c.url === `${P}/suggestions/apply`)?.body).toEqual({ comments: [SUG], expectedHeadOid: B, message: "Öneri uygulandı" });
    });

    it("Topluya ekle collects suggestions; the bar commits them together; a refusal is explained", async () => {
      const calls = mockApi(
        routes(pull(), {
          [`GET ${P}/files`]: files,
          [`GET ${P}/threads`]: threads([withSuggestion("t1", SUG, "a"), withSuggestion("t2", SUG2, "b", open, { line: 3, originalLine: 3, diffHunk: " üç" })]),
          [`POST ${P}/suggestions/apply`]: { status: 409, body: { message: "suggestion_outdated", comments: [SUG2] } },
        }),
      );
      wrap(<PullView tab="files" />);
      await screen.findAllByTestId("suggestion");
      for (const b of screen.getAllByRole("button", { name: "Topluya ekle" })) fireEvent.click(b);
      const bar = screen.getByTestId("suggestion-batch");
      expect(bar.textContent).toContain("2 öneri seçili");
      fireEvent.click(within(bar).getByRole("button", { name: "Önerileri commit et (2)" }));
      const commit = within(bar).getByRole("form", { name: "Öneri commit mesajı" });
      expect((within(commit).getByRole("textbox") as HTMLInputElement).value).toBe("2 öneri uygulandı");
      fireEvent.submit(commit);
      expect((await within(bar).findByRole("alert")).textContent).toBe("Öneri yazıldıktan sonra bu satırlar değişti; öneri artık uygulanamaz.");
      expect(calls.find((c) => c.url === `${P}/suggestions/apply`)?.body).toMatchObject({ comments: [SUG, SUG2], expectedHeadOid: B });
      fireEvent.click(within(bar).getAllByRole("button", { name: "Vazgeç" })[0]!);
      expect(screen.queryByTestId("suggestion-batch")).toBeNull();
    });

    it("applied, outdated, many and no permission: shown, without apply buttons", async () => {
      mockApi(
        routes(pull(), {
          [`GET ${P}/files`]: files,
          [`GET ${P}/threads`]: threads([
            withSuggestion("t1", SUG, "a", { state: "applied", applied: { commit: A, by: user("mehmet"), at: now }, viewer: { canApply: false } }),
            withSuggestion("t2", SUG2, "b", { state: "outdated", applied: null, viewer: { canApply: false } }, { line: 3, originalLine: 3 }),
            thread("t3", { line: 1, originalLine: 1, comments: [lc("c3", "\`\`\`suggestion\nx\n\`\`\`\n\`\`\`suggestion\ny\n\`\`\`", { suggestion: { state: "many", applied: null, viewer: { canApply: false } } })] }),
          ]),
        }),
      );
      wrap(<PullView tab="files" />);
      const boxes = await screen.findAllByTestId("suggestion");
      expect(boxes).toHaveLength(2);
      expect(boxes[0]!.textContent).toContain(`uygulandı · ${A.slice(0, 7)} · mehmet`);
      expect(within(boxes[0]!).getByRole("link").getAttribute("href")).toBe(`/ayse/demo/commit/${A}`);
      expect(boxes[1]!.textContent).toContain("eski · satırlar değişti");
      expect(screen.queryByRole("button", { name: "Öneriyi uygula" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Topluya ekle" })).toBeNull();
      expect(screen.getByText(/birden çok öneri bloğu var/)).toBeTruthy();
    });

    it("a reply can suggest on the thread's lines; the timeline names applied suggestions", async () => {
      mockApi(
        routes(pull(), {
          [`GET ${P}/files`]: files,
          [`GET ${P}/threads`]: threads([thread("t1", { startLine: 1, originalStartLine: 1, diffHunk: " bir\n-iki\n+İKİ" })]),
          [`GET ${P}/timeline`]: { status: 200, body: { truncated: false, items: [{ kind: "event", id: "e9", type: "suggestions_applied", actor: user("mehmet"), metadata: { commit: A, count: 2 }, createdAt: now }] } },
        }),
      );
      wrap(<PullView tab="files" />);
      const shown = await screen.findByTestId("review-thread");
      expect(shown.getAttribute("aria-label")).toBe(`${FILE} 1–2. satırlar konuşması`);
      fireEvent.click(within(shown).getByRole("button", { name: "Yanıt yaz…" }));
      fireEvent.click(within(shown).getByRole("button", { name: "Öneri ekle" }));
      expect((within(shown).getByRole("textbox", { name: "Yanıt" }) as HTMLTextAreaElement).value).toBe("\`\`\`suggestion\nbir\nİKİ\n\`\`\`\n");
      cleanup();
      wrap(<PullView tab="conversation" />);
      expect((await screen.findByTestId("event-suggestions_applied")).textContent).toContain(`mehmet 2 öneriyi uyguladı (${A.slice(0, 7)})`);
    });
  });
});

describe("New pull request from compare", () => {
  const REFS = { status: 200, body: { defaultBranch: "main", branches: [{ name: "feature/x", oid: B }, { name: "main", oid: A }], tags: [{ name: "v1", oid: A }] } };
  const compare = {
    status: 200,
    body: {
      base: { ref: "main", oid: A },
      head: { ref: "feature/x", oid: B },
      mergeBase: A,
      ahead: 1,
      behind: 0,
      commits: [{ oid: B, parents: [A], subject: "Giriş sayfası", authorName: "M", authorEmail: "m@example.test", authoredAt: now, committerName: "M", committerEmail: "m@example.test", committedAt: now }],
      diff: null,
    },
  };

  it("opens a pull request between two branches and goes to it", async () => {
    nav.params = { namespace: "ayse", repo: "demo", spec: ["main...feature", "x"] };
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/refs`]: REFS,
      [`GET ${R}/compare`]: compare,
      [`POST ${R}/pulls`]: { status: 201, body: pull({ number: 12 }) },
    });
    wrap(<CompareView />);
    const form = await screen.findByRole("form", { name: "Pull request oluştur" });
    expect((within(form).getByLabelText("Başlık") as HTMLInputElement).value).toBe("Giriş sayfası");
    fireEvent.click(within(form).getByLabelText("Taslak olarak aç"));
    fireEvent.submit(form);
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith("/ayse/demo/pull/12"));
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ title: "Giriş sayfası", body: "", source: "feature/x", target: "main", draft: true });
  });

  it("an existing pull request for the pair is explained; no form for tags or without permission", async () => {
    nav.params = { namespace: "ayse", repo: "demo", spec: ["main...feature", "x"] };
    mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/refs`]: REFS,
      [`GET ${R}/compare`]: compare,
      [`POST ${R}/pulls`]: { status: 409, body: { message: "pull_request_exists" } },
    });
    wrap(<CompareView />);
    fireEvent.submit(await screen.findByRole("form", { name: "Pull request oluştur" }));
    expect(await screen.findByText("Bu iki dal için zaten açık bir pull request var.")).toBeTruthy();

    cleanup();
    mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(["repository.read"]), [`GET ${R}/refs`]: REFS, [`GET ${R}/compare`]: compare });
    wrap(<CompareView />);
    await screen.findByTestId("compare-summary");
    expect(screen.queryByRole("form", { name: "Pull request oluştur" })).toBeNull();

    cleanup();
    nav.params = { namespace: "ayse", repo: "demo", spec: ["main...v1"] };
    mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(), [`GET ${R}/refs`]: REFS, [`GET ${R}/compare`]: compare });
    wrap(<CompareView />);
    await screen.findByTestId("compare-summary");
    expect(screen.queryByRole("form", { name: "Pull request oluştur" })).toBeNull();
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

  it("the pull request list", async () => {
    mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/pulls`]: { status: 200, body: { items: [{ ...pull({ isDraft: true }), body: undefined }], page: 1, pageSize: 25, total: 1, counts: { open: 1, closed: 5 } } },
    });
    english(<PullsView />);
    const row = await screen.findByTestId("pull-7");
    expect(row.textContent).toContain("mehmet opened");
    expect(within(row).getByText("Draft")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Pull requests" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "New pull request" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /1 Open/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: /5 Closed/ })).toBeTruthy();
  });

  it("the conversation: tabs, merge box, reviewers and comment form", async () => {
    mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(), [`GET ${P}`]: { status: 200, body: pull() }, [`GET ${P}/timeline`]: TIMELINE });
    english(<PullView tab="conversation" />);
    await screen.findByTestId("pull-title");
    expect(screen.getByRole("link", { name: "Conversation" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Commits/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Files changed" })).toBeTruthy();
    expect(screen.getByText("2 commits")).toBeTruthy();
    expect((await screen.findByTestId("comment-deleted")).textContent).toBe("This comment was deleted.");
    expect(screen.getByText("No conflicts; this branch can be merged.")).toBeTruthy();
    const form = screen.getByRole("form", { name: "Merge" });
    expect(within(form).getByLabelText("Squash and merge")).toBeTruthy();
    expect(within(form).getByRole("button", { name: "Merge pull request" })).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "Reviewers" })).getByText("zeynep")).toBeTruthy();
    expect(screen.getByLabelText("awaiting review")).toBeTruthy();
    const comment = screen.getByRole("form", { name: "Add a comment" });
    expect(within(comment).getByRole("button", { name: "Close pull request" })).toBeTruthy();
    expect(within(comment).getByRole("button", { name: "Comment" })).toBeTruthy();
  });

  it("the files tab review bar", async () => {
    const files = { status: 200, body: { baseOid: A, headOid: B, diff: { fileCount: 0, additions: 0, deletions: 0, truncated: false, files: [] } } };
    mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${P}`]: { status: 200, body: pull({ viewer: { ...viewer, canEdit: false } }) },
      [`GET ${P}/files`]: files,
      [`GET ${P}/threads`]: { status: 200, body: { threads: [] } },
    });
    english(<PullView tab="files" />);
    const bar = await screen.findByTestId("review-bar");
    expect(bar.textContent).toContain("Use the + button next to a line number to add a line comment.");
    fireEvent.click(within(bar).getByRole("button", { name: "Finish your review" }));
    const form = screen.getByRole("form", { name: "Submit review" });
    expect(within(form).getByRole("radio", { name: /Request changes/ })).toBeTruthy();
    expect(form.textContent).toContain("Approving and requesting changes need the Developer role or above.");
  });

  it("the merge box lists unmet requirements", async () => {
    const requirements = { ...NO_REQUIREMENTS, patterns: ["main"], requiredApprovals: 2, approvals: ["ali"], requiredChecks: [{ context: "ci/build", state: "failure" }], satisfied: false };
    mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${P}`]: { status: 200, body: pull({ mergeability: { status: "blocked", reason: "requirements", conflicts: [], requirements } }) },
      [`GET ${P}/timeline`]: TIMELINE,
    });
    english(<PullView tab="conversation" />);
    const list = await screen.findByRole("list", { name: "Merge requirements" });
    expect(list.textContent).toContain("1/2 approvals");
    expect(list.textContent).toContain("Check ci/build: failed");
    expect(list.textContent).toContain("Branch protection: main");
    expect(screen.getByText("The reviews or checks required by branch protection are not complete yet.")).toBeTruthy();
  });
});
