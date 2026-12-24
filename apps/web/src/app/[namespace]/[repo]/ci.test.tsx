import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { ChecksBox } from "./ci/checks";
import { CiRunView } from "./ci/ci-run-view";
import { CiRunsView } from "./ci/ci-runs-view";
import { CiSecrets } from "./settings/ci-secrets";

const nav = vi.hoisted(() => ({
  router: { replace: vi.fn(), push: vi.fn() },
  params: { namespace: "ayse", repo: "demo" } as Record<string, string>,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => nav.router,
  usePathname: () => "/ayse/demo/ci",
  useParams: () => nav.params,
  useSearchParams: () => new URLSearchParams(),
}));

beforeEach(() => {
  nav.router.push.mockReset();
  nav.params = { namespace: "ayse", repo: "demo" };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const R = "/api/v1/repos/ayse/demo";
const A = "a".repeat(40);
const now = new Date().toISOString();
const XSS = '<img src=x onerror="alert(1)">';
const wrap = (ui: React.ReactNode) => render(<SessionProvider>{ui}</SessionProvider>);
const session = { status: 200, body: sessionInfo({ mfaEnabled: true }) };
const repoBody = {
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
  access: { role: "MAINTAINER", viaSystemRole: false, permissions: ["repository.read", "repository.settings", "ci.run"], overridePermissions: [] },
  cloneUrls: { https: "http://127.0.0.1:3000/ayse/demo.git", ssh: null },
};
const repo = { status: 200, body: repoBody };
const user = { username: "ayse", displayName: "Ayşe Yılmaz" };
const summary = (number: number, state: string, extra: object = {}) => ({
  number,
  sha: A,
  branch: "main",
  title: `Değişiklik ${number}`,
  event: "push",
  pullRequest: null,
  state,
  triggeredBy: user,
  createdAt: now,
  startedAt: now,
  finishedAt: state === "running" ? null : now,
  ...extra,
});
const step = (index: number, name: string, state: string, exitCode: number | null) => ({ index, name, script: `npm run ${name}`, state, exitCode, startedAt: now, finishedAt: now });
const job = (id: string, name: string, state: string, steps: object[], extra: object = {}) => ({
  id,
  name,
  image: "node:22",
  state,
  timeoutMinutes: 20,
  error: null,
  cancelRequested: false,
  logTruncated: false,
  startedAt: now,
  finishedAt: now,
  steps,
  ...extra,
});
const J1 = "01a23d11-29bf-7198-a68b-000000000001";
const J2 = "01a23d11-29bf-7198-a68b-000000000002";

describe("CiRunsView (P12-11)", () => {
  it("without a configuration offers the suggested one, ready to copy", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText } });
    mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo,
      [`GET ${R}/ci/runs`]: { status: 200, body: { items: [], page: 1, pageSize: 25, total: 0, hasConfig: false, canRun: true } },
    });
    wrap(<CiRunsView />);
    const box = await screen.findByRole("region", { name: "CI kurulumu" });
    expect(within(box).getByText("Bu repoda CI henüz kurulmadı.")).toBeTruthy();
    expect(within(box).getByLabelText("Önerilen yapılandırma").textContent).toContain("image: node:22");
    fireEvent.click(within(box).getByRole("button", { name: "Kopyala" }));
    await waitFor(() => expect(within(box).getByRole("button", { name: "Kopyalandı" })).toBeTruthy());
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("npm ci"));
    expect(screen.queryByText("Henüz çalıştırma yok.")).toBeNull();
  });

  it("lists runs with state, branch and commit; the filter asks the API again", async () => {
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo,
      [`GET ${R}/ci/runs`]: (call) => ({
        status: 200,
        body: {
          items: call.url.includes("state=failure") ? [summary(2, "failure")] : [summary(3, "success", { title: XSS }), summary(2, "failure", { event: "pull_request", pullRequest: 7 })],
          page: 1,
          pageSize: 25,
          total: 2,
          hasConfig: true,
          canRun: true,
        },
      }),
    });
    wrap(<CiRunsView />);
    const list = await screen.findByRole("list", { name: "Çalıştırmalar" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByRole("link", { name: XSS }).getAttribute("href")).toBe("/ayse/demo/ci/runs/3");
    expect(within(rows[0]!).getByText("Başarılı")).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();
    expect(within(rows[1]!).getByText("(PR #7)")).toBeTruthy();
    expect(within(rows[1]!).getByText("Başarısız")).toBeTruthy();
    expect(screen.getByText(/günlükleri 30 gün saklanır/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Durum"), { target: { value: "failure" } });
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Çalıştırmalar" })).getAllByRole("listitem")).toHaveLength(1));
    expect(calls.some((c) => c.url.includes("state=failure"))).toBe(true);
  });
});

describe("CiRunView (P12-11)", () => {
  const run = (extra: object = {}) => ({
    ...summary(4, "failure"),
    configError: null,
    rerunOf: null,
    canRun: true,
    jobs: [
      job(J1, "lint", "success", [step(0, "lint", "success", 0)]),
      job(J2, "build", "failure", [step(0, "install", "success", 0), step(1, "test", "failure", 3)]),
    ],
    ...extra,
  });
  const log = {
    status: 200,
    body: {
      chunks: [
        { seq: 0, step: null, content: "imaj hazır\n" },
        { seq: 1, step: 0, content: "added 10 packages\n" },
        { seq: 2, step: 1, content: `$ npm run test\n\x1b[31mFAIL\x1b[0m src/a.test.js\n${XSS}\n` },
      ],
      done: true,
      more: false,
    },
  };

  it("notes a job whose output went to Pages and links the site in the header (ADR-066 §10)", async () => {
    nav.params = { namespace: "ayse", repo: "demo", number: "4" };
    const body = run({ jobs: [job(J2, "build", "success", [step(0, "build", "success", 0)], { pages: { state: "ready", error: null } })] });
    mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: { status: 200, body: { ...repoBody, pagesUrl: "https://ayse-demo.pages.test/" } },
      [`GET ${R}/ci/runs/4`]: { status: 200, body },
      [`GET ${R}/ci/jobs/${J2}/log`]: log,
    });
    wrap(<CiRunView />);
    const panel = await screen.findByRole("region", { name: "İş: build" });
    expect(within(panel).getByText("Pages'e yüklendi")).toBeTruthy();
    expect(within(panel).getByRole("link", { name: "Pages ayarları" }).getAttribute("href")).toBe("/ayse/demo/settings#pages");
    expect(screen.getByRole("link", { name: "ayse-demo.pages.test" }).getAttribute("href")).toBe("https://ayse-demo.pages.test/");
  });

  it("opens the failed job and its failed step; colours become classes and log text stays text", async () => {
    nav.params = { namespace: "ayse", repo: "demo", number: "4" };
    mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo, [`GET ${R}/ci/runs/4`]: { status: 200, body: run() }, [`GET ${R}/ci/jobs/${J2}/log`]: log });
    wrap(<CiRunView />);
    const jobs = await screen.findByRole("navigation", { name: "İşler" });
    expect(within(jobs).getByRole("button", { name: /build/ }).getAttribute("aria-current")).toBe("true");
    const panel = await screen.findByRole("region", { name: "İş: build" });
    const failed = within(panel).getByRole("button", { name: /test/ });
    expect(failed.getAttribute("aria-expanded")).toBe("true");
    expect(within(panel).getByRole("button", { name: /install/ }).getAttribute("aria-expanded")).toBe("false");
    expect(within(panel).getByText("çıkış kodu 3")).toBeTruthy();
    const fail = await within(panel).findByText("FAIL");
    expect(fail.className).toBe("text-danger");
    expect(within(panel).getByText(XSS)).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();
    // the command comes once, from the log
    expect(within(panel).getAllByText("$ npm run test")).toHaveLength(1);
    expect(within(panel).queryByText("added 10 packages")).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: /install/ }));
    expect(within(panel).getByText("added 10 packages")).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: /Hazırlık/ }));
    expect(within(panel).getByText("imaj hazır")).toBeTruthy();
  });

  it("re-runs a finished run and opens the new one; a configuration error says where", async () => {
    nav.params = { namespace: "ayse", repo: "demo", number: "4" };
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo,
      [`GET ${R}/ci/runs/4`]: { status: 200, body: run({ jobs: [], configError: "ci_config_unknown_key", configErrorParams: { line: 5, path: "jobs.build.steps.0.uses", key: "uses" } }) },
      [`POST ${R}/ci/runs/4/rerun`]: { status: 201, body: run({ number: 5, state: "queued" }) },
    });
    wrap(<CiRunView />);
    // the API sends a code with its values (ADR-084); the screen words it
    expect((await screen.findByText(/5\. satır/)).textContent).toBe(
      '5. satır (jobs.build.steps.0.uses): Bilinmeyen alan "uses". Hazır eylemler (uses:) desteklenmiyor; komutu run: ile yazın. Kod zaten çalışma dizininde.',
    );
    fireEvent.click(screen.getByRole("button", { name: "Yeniden çalıştır" }));
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith("/ayse/demo/ci/runs/5"));
    expect(calls.find((c) => c.method === "POST")!.headers["X-CSRF-Token"] ?? calls.find((c) => c.method === "POST")!.headers["x-csrf-token"]).toBe("csrf-token-from-session");
  });

  it("an active run can be cancelled; without ci.run there are no buttons", async () => {
    nav.params = { namespace: "ayse", repo: "demo", number: "4" };
    mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo,
      [`GET ${R}/ci/runs/4`]: { status: 200, body: run({ state: "running", jobs: [job(J1, "build", "queued", [step(0, "test", "queued", null)], { startedAt: null, finishedAt: null })] }) },
      [`GET ${R}/ci/jobs/${J1}/log`]: { status: 200, body: { chunks: [], done: false, more: false } },
    });
    wrap(<CiRunView />);
    expect(await screen.findByRole("button", { name: "İptal et" })).toBeTruthy();
    expect(screen.getByText("İş sırada; boş bir çalıştırıcı bekleniyor.")).toBeTruthy();
    cleanup();
    mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo, [`GET ${R}/ci/runs/4`]: { status: 200, body: run({ canRun: false, jobs: [] }) } });
    wrap(<CiRunView />);
    await screen.findByText("Değişiklik 4", { exact: false });
    expect(screen.queryByRole("button", { name: "Yeniden çalıştır" })).toBeNull();
  });
});

describe("ChecksBox (P12-11)", () => {
  it("lists each context with its state and links only to safe targets", async () => {
    mockApi({
      [`GET ${R}/commits/${A}/statuses`]: {
        status: 200,
        body: {
          sha: A,
          state: "failure",
          statuses: [
            { context: "ci/build", state: "failure", description: "Başarısız · 41 sn", targetUrl: "/ayse/demo/ci/runs/4", createdAt: now },
            { context: "ci/lint", state: "success", description: "Başarılı · 3 sn", targetUrl: "javascript:alert(1)", createdAt: now },
          ],
        },
      },
    });
    render(<ChecksBox fullName="ayse/demo" sha={A} />);
    const box = await screen.findByRole("region", { name: "Kontroller" });
    expect(within(box).getByText(/Bazı kontroller başarısız/).textContent).toContain("1 başarılı, 1 başarısız");
    const links = within(box).getAllByRole("link", { name: "Ayrıntılar" });
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/ayse/demo/ci/runs/4"]);
  });

  it("refreshes while pending and tells the page when the state moves (the merge box reads it)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let state = "pending";
      mockApi({
        [`GET ${R}/commits/${A}/statuses`]: () => ({
          status: 200,
          body: { sha: A, state, statuses: [{ context: "ci/build", state, description: "", targetUrl: null, createdAt: now }] },
        }),
      });
      const onChange = vi.fn();
      render(<ChecksBox fullName="ayse/demo" sha={A} onChange={onChange} />);
      // generous waits: under a full parallel run the first render and the refetch can take over a second
      await screen.findByText(/Kontroller sürüyor/, undefined, { timeout: 5000 });
      expect(onChange).not.toHaveBeenCalled();
      state = "failure";
      await vi.advanceTimersByTimeAsync(5000);
      await screen.findByText(/Bazı kontroller başarısız/, undefined, { timeout: 5000 });
      expect(onChange).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows nothing for a commit without statuses", async () => {
    const calls = mockApi({ [`GET ${R}/commits/${A}/statuses`]: { status: 200, body: { sha: A, state: null, statuses: [] } } });
    const { container } = render(<ChecksBox fullName="ayse/demo" sha={A} />);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(container.textContent).toBe("");
  });
});

describe("CiSecrets (P12-11)", () => {
  const listBody = { items: [{ name: "API_KEY", updatedBy: user, createdAt: now, updatedAt: now }], max: 50 };

  it("shows names only, adds a secret with PUT and checks the name first", async () => {
    const calls = mockApi({
      [`GET ${R}/ci/secrets`]: { status: 200, body: listBody },
      [`PUT ${R}/ci/secrets/DEPLOY_TOKEN`]: { status: 201, body: { name: "DEPLOY_TOKEN", updatedBy: user, createdAt: now, updatedAt: now } },
    });
    render(<CiSecrets repo={repoBody as never} />);
    expect(await screen.findByText("API_KEY")).toBeTruthy();
    const form = screen.getByRole("form", { name: "Secret ekle" });
    fireEvent.change(within(form).getByLabelText("Ad"), { target: { value: "deploy-token" } });
    fireEvent.change(within(form).getByLabelText("Değer"), { target: { value: "s3cr3t" } });
    fireEvent.submit(form);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(0);
    fireEvent.change(within(form).getByLabelText("Ad"), { target: { value: "DEPLOY_TOKEN" } });
    fireEvent.submit(form);
    expect(await screen.findByText("DEPLOY_TOKEN eklendi.")).toBeTruthy();
    expect(calls.find((c) => c.method === "PUT")!.body).toEqual({ value: "s3cr3t" });
    expect(screen.queryByText("s3cr3t")).toBeNull();
  });

  it("changing a value keeps the name; an archived repository is read-only", async () => {
    const calls = mockApi({ [`GET ${R}/ci/secrets`]: { status: 200, body: listBody }, [`PUT ${R}/ci/secrets/API_KEY`]: { status: 200, body: listBody.items[0] } });
    render(<CiSecrets repo={repoBody as never} />);
    fireEvent.click(await screen.findByRole("button", { name: "Değiştir" }));
    const form = screen.getByRole("form", { name: "API_KEY değerini değiştir" });
    fireEvent.change(within(form).getByLabelText("Değer"), { target: { value: "yeni" } });
    fireEvent.submit(form);
    expect(await screen.findByText("API_KEY güncellendi.")).toBeTruthy();
    expect(calls.find((c) => c.method === "PUT")!.url).toBe(`${R}/ci/secrets/API_KEY`);
    cleanup();
    mockApi({ [`GET ${R}/ci/secrets`]: { status: 200, body: listBody } });
    render(<CiSecrets repo={{ ...repoBody, isArchived: true } as never} />);
    await screen.findByText("API_KEY");
    expect(screen.queryByRole("button", { name: "Değiştir" })).toBeNull();
    expect(screen.queryByRole("form")).toBeNull();
  });
});
