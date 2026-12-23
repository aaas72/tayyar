import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { MaintenanceView } from "./maintenance-view";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/admin/maintenance" }));

beforeEach(() => router.replace.mockReset());
afterEach(cleanup);

let n = 0;
const run = (kind: string, over: Record<string, unknown> = {}) => ({
  id: `01a23d11-29bf-7198-a68b-${String(++n).padStart(12, "0")}`,
  kind,
  status: "SUCCEEDED",
  startedAt: new Date(Date.now() - n * 3_600_000).toISOString(),
  finishedAt: new Date(Date.now() - n * 3_600_000 + 60_000).toISOString(),
  triggeredBy: null,
  summary: {},
  ...over,
});
const RUNS = () => [
  run("reconcile", {
    triggeredBy: "ayse",
    summary: {
      clean: false,
      applied: false,
      repositories: 9,
      missingOnDisk: { count: 1, items: [{ id: "x", fullName: "ekip/<script>", location: "active" }] },
      strayDirectories: { count: 0, items: [] },
      prHeadRepair: { count: 0, items: [] },
      prHeadMissing: { count: 0, items: [] },
      releasesWithoutTag: { count: 2, items: [{ repositoryId: "r", tagName: "v1" }, { repositoryId: "r", tagName: "v2" }] },
      unfinishedPushes: { count: 0, sample: [] },
    },
  }),
  run("backup", { summary: { dir: "2026-12-05T02-00-00-000Z", repositories: 4, empty: 1, missing: [], bytes: 2048, freezeSeconds: 2.4 } }),
  run("audit_verify", { status: "FAILED", summary: { ok: false, checked: 10, firstBadSeq: "7", reason: "hash mismatch", late: 0 } }),
  run("backup", { status: "FAILED", summary: { error: "pg_dump failed (exit 1)" } }),
];

function renderAs(role: string, routes: Parameters<typeof mockApi>[0] = {}) {
  const calls = mockApi({
    "GET /api/v1/auth/session": { status: 200, body: sessionInfo({ role, mfaEnabled: true }) },
    "GET /api/v1/admin/maintenance-runs": (call) => {
      const kind = new URL(call.url, "http://x").searchParams.get("kind");
      return { status: 200, body: { items: RUNS().filter((r) => !kind || r.kind === kind) } };
    },
    ...routes,
  });
  render(
    <SessionProvider>
      <MaintenanceView />
    </SessionProvider>,
  );
  return calls;
}

describe("MaintenanceView", () => {
  it("USER is sent away", async () => {
    const calls = renderAs("USER");
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/"));
    expect(calls.some((c) => c.url.startsWith("/api/v1/admin/maintenance-runs"))).toBe(false);
  });

  it("AUDITOR reads runs with a one-line result; no start button", async () => {
    renderAs("AUDITOR");
    const rows = await screen.findAllByRole("listitem");
    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect(screen.getByText("diskte olmayan repo: 1 · etiketi olmayan sürüm: 2")).toBeTruthy();
    expect(screen.getByText("3 fark")).toBeTruthy();
    expect(screen.getByText("4 repo · 1 boş · 2.0 KB · yazma dondurma 2 sn")).toBeTruthy();
    expect(screen.getByText("hash mismatch · ilk hatalı kayıt #7")).toBeTruthy();
    expect(screen.getByText("sorun bulundu")).toBeTruthy();
    expect(screen.getByText("Veritabanı dökümü alınamadı. (pg_dump failed (exit 1))")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Uzlaştırmayı çalıştır" })).toBeNull();
  });

  it("the reconcile report lists findings as text", async () => {
    renderAs("AUDITOR");
    const [first] = await screen.findAllByRole("listitem");
    fireEvent.click(within(first!).getByText("Uzlaştırma"));
    expect(within(first!).getByText("ekip/<script> · active")).toBeTruthy();
    expect(within(first!).getByText("r · v2")).toBeTruthy();
    expect(within(first!).getByText("ayse")).toBeTruthy();
  });

  it("the kind filter asks the API for that kind only", async () => {
    const calls = renderAs("AUDITOR");
    await screen.findAllByRole("listitem");
    fireEvent.click(screen.getByRole("button", { name: "Yedek" }));
    await waitFor(() => expect(calls.at(-1)!.url).toContain("kind=backup"));
    expect(screen.getByRole("button", { name: "Yedek" }).getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(screen.queryByText("3 fark")).toBeNull());
  });

  it("ADR-081: repository maintenance and the integrity check show their result and can be started by an ADMIN", async () => {
    const extra = [
      run("repo_maintenance", { summary: { repositories: 12, maintained: 3, skipped: 9, missing: 0, failed: 0, failedIds: [], reclaimedKib: 2048, seconds: 14, stoppedForBackup: false } }),
      run("repo_fsck", { summary: { repositories: 12, checked: 12, missing: 0, corrupt: 1, corruptIds: ["x"], errors: 0, seconds: 30, stoppedForBackup: false } }),
    ];
    const calls = renderAs("ADMIN", {
      "GET /api/v1/admin/maintenance-runs": { status: 200, body: { items: extra } },
      "POST /api/v1/admin/repo-maintenance": { status: 202, body: { runId: extra[0]!.id } },
      "POST /api/v1/admin/repo-fsck": { status: 409, body: { message: "repo_maintenance_running" } },
    });
    expect(await screen.findByText(/^3 repo sıkıştırıldı · 9 repoda yapılacak iş yoktu · 2[.,]?0? ?Mi?B kazanıldı · 14 sn$/)).toBeTruthy();
    expect(screen.getByText("12 / 12 repo kontrol edildi · 1 repoda bozulma · 30 sn")).toBeTruthy();
    expect(screen.getByText("1 bozuk repo")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Repo bakımını çalıştır" }));
    expect(await screen.findByText("Repo bakımı başladı. Bitince sonucu aşağıda görünür.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Bütünlük kontrolü yap" }));
    expect((await screen.findByRole("alert")).textContent).toContain("zaten çalışıyor");
    expect(calls.filter((c) => c.method === "POST").map((c) => c.url)).toEqual(["/api/v1/admin/repo-maintenance", "/api/v1/admin/repo-fsck"]);
  });

  it("ADMIN starts a reconcile; the list refreshes until it is done", async () => {
    let started = false;
    let polls = 0;
    const running = run("reconcile", { status: "RUNNING", finishedAt: null, triggeredBy: "ayse" });
    const calls = renderAs("ADMIN", {
      "POST /api/v1/admin/reconcile": () => {
        started = true;
        return { status: 202, body: { runId: running.id } };
      },
      "GET /api/v1/admin/maintenance-runs": () => {
        if (started) polls++;
        const head = !started ? [] : polls < 2 ? [running] : [{ ...running, status: "SUCCEEDED", finishedAt: new Date().toISOString(), summary: { clean: true, repositories: 9 } }];
        return { status: 200, body: { items: [...head, ...RUNS()] } };
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Uzlaştırmayı çalıştır" }));
    expect(await screen.findByText("Uzlaştırma başladı. Bitince sonucu aşağıda görünür.")).toBeTruthy();
    expect(await screen.findByText("çalışıyor")).toBeTruthy();
    expect(await screen.findByText("temiz", {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByText("çalışıyor")).toBeNull();
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  }, 10_000);
});
