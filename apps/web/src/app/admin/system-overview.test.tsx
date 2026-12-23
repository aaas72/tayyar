import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { LocaleProvider } from "@/i18n";
import { barWidth, SystemOverview } from "./system-overview";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/admin" }));

beforeEach(() => router.replace.mockReset());
afterEach(cleanup);

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const run = (kind: string, over: Record<string, unknown> = {}) => ({
  id: "01a23d11-29bf-7198-a68b-b19e490783c7",
  kind,
  status: "SUCCEEDED",
  startedAt: ago(60 * 48),
  finishedAt: ago(60 * 48 - 2),
  triggeredBy: null,
  summary: {},
  ...over,
});
const GB = 1024 ** 3;
const status = (over: Record<string, unknown> = {}) => ({
  version: { app: "0.9.0", node: "24.11.0", git: "2.47.1" },
  counts: { users: { active: 148, suspended: 3, deactivated: 1 }, projects: 21, repositories: { active: 312, trash: 4 }, openPullRequests: 37 },
  storage: { totalBytes: 500 * GB, freeBytes: 85 * GB, usedPercent: 83, level: "warning", writeBlock: null, pagesBytes: 3 * GB },
  database: { sizeBytes: 1.8 * GB },
  maintenance: {
    lastBackup: run("backup", { summary: { dir: "2026-12-05T02-00-00-000Z", repositories: 312, empty: 8, missing: [], bytes: 38.4 * GB, freezeSeconds: 41 } }),
    lastRestore: null,
    lastReconcile: run("reconcile", { summary: { clean: false, applied: false, repositories: 312, strayDirectories: { count: 1, items: [] }, missingOnDisk: { count: 0, items: [] } } }),
    lastAuditVerify: run("audit_verify", { summary: { ok: true, checked: 48201 } }),
    lastSeal: { seq: "48213", at: ago(2) },
    unsealed: 12,
  },
  email: { enabled: true, smtp: { host: "smtp.sirket.example", port: 587, security: "starttls" }, last24h: { pending: 2, sent: 212, failed: 0 }, backlog: 2 },
  ...over,
});

function renderAs(role: string, routes: Parameters<typeof mockApi>[0] = {}) {
  const calls = mockApi({
    "GET /api/v1/auth/session": { status: 200, body: sessionInfo({ role, mfaEnabled: true }) },
    "GET /api/v1/admin/system": { status: 200, body: status() },
    "GET /api/v1/admin/alerts": { status: 200, body: { open: [], recent: [] } },
    ...routes,
  });
  render(
    <SessionProvider>
      <SystemOverview />
    </SessionProvider>,
  );
  return calls;
}

const card = async (name: string) => screen.findByRole("region", { name });

describe("barWidth", () => {
  it("rounds to 5 % steps within 0–100", () => {
    expect([-3, 0, 2, 83, 99, 100, 140].map(barWidth)).toEqual(["w-0", "w-0", "w-0", "w-[85%]", "w-full", "w-full", "w-full"]);
  });
});

describe("SystemOverview", () => {
  it("USER is sent away and nothing is loaded", async () => {
    const calls = renderAs("USER");
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/"));
    expect(calls.some((c) => c.url.startsWith("/api/v1/admin/system"))).toBe(false);
  });

  it("counts and one card per area, with the state as text", async () => {
    renderAs("AUDITOR");
    const dl = await screen.findByLabelText("Sayılar");
    expect(within(dl).getByText("148")).toBeTruthy();
    expect(within(dl).getByText("aktif kullanıcı · 3 askıda")).toBeTruthy();
    expect(within(dl).getByText("repo · 4 çöp kutusunda")).toBeTruthy();
    expect(within(dl).getByText("1.8 GB")).toBeTruthy();
    expect(screen.getByText("Tayyar 0.9.0 · Git 2.47.1 · Node 24.11.0", { exact: false })).toBeTruthy();

    const disk = await card("Git depolama");
    expect(within(disk).getByText("%83 · uyarı")).toBeTruthy();
    expect(within(disk).getByRole("meter", { name: "Disk kullanımı" }).getAttribute("aria-valuenow")).toBe("83");
    expect(within(disk).getByText("415.0 GB / 500.0 GB")).toBeTruthy();
    expect(within(disk).getByText("açık")).toBeTruthy();
    expect(within(disk).getByText("Pages siteleri").nextElementSibling?.textContent).toBe("3.0 GB");
    expect(disk.className).toContain("border-t-attention");

    const backup = await card("Yedek");
    expect(within(backup).getByText("başarılı")).toBeTruthy();
    expect(within(backup).getByText("312 repo · 8 boş · 38.4 GB · yazma dondurma 41 sn")).toBeTruthy();
    expect(within(await card("Depo tutarlılık kontrolü")).getByText("1 fark")).toBeTruthy();
    expect(within(await card("Denetim kayıtları")).getByText("sağlam")).toBeTruthy();
    expect(within(await card("Denetim kayıtları")).getByText("12")).toBeTruthy();
    expect(within(await card("E-posta")).getByText("smtp.sirket.example:587 · STARTTLS")).toBeTruthy();
    expect(within(await card("Geri yükleme")).getByText("hiç yok")).toBeTruthy();
  });

  it("AUDITOR gets no action buttons", async () => {
    renderAs("AUDITOR");
    await card("Depo tutarlılık kontrolü");
    expect(screen.queryByRole("button", { name: "Şimdi çalıştır" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Bana test e-postası gönder" })).toBeNull();
  });

  it("ADMIN starts a reconcile and sends a test e-mail; a running reconcile is explained", async () => {
    let reconcileStatus = 202;
    const calls = renderAs("ADMIN", {
      "POST /api/v1/admin/reconcile": () => (reconcileStatus === 202 ? { status: 202, body: { runId: "x" } } : { status: 409, body: { message: "reconcile_running" } }),
      "POST /api/v1/admin/system/test-email": { status: 202, body: { queued: true, to: "ayse@example.test" } },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Şimdi çalıştır" }));
    expect(await screen.findByText(/Tutarlılık kontrolü başladı; yalnızca rapor üretir/)).toBeTruthy();
    expect(calls.filter((c) => c.method === "POST" && c.url === "/api/v1/admin/reconcile")).toHaveLength(1);
    expect(calls.filter((c) => c.url === "/api/v1/admin/system").length).toBeGreaterThanOrEqual(2);

    reconcileStatus = 409;
    fireEvent.click(screen.getByRole("button", { name: "Şimdi çalıştır" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Bir uzlaştırma zaten çalışıyor");

    fireEvent.click(screen.getByRole("button", { name: "Bana test e-postası gönder" }));
    expect(await screen.findByText("Test e-postası ayse@example.test adresine gönderilmek üzere kuyruğa alındı.")).toBeTruthy();
  });

  it("code search card: counts, failures; ADMIN rebuilds the index, AUDITOR only reads", async () => {
    const searchStatus = {
      enabled: true,
      repositories: { total: 12, ready: 9, queued: 1, running: 1, failed: 1, partial: 2 },
      files: 4321,
      bytes: 9 * 1024 * 1024,
      diskBytes: 30 * 1024 * 1024,
      failures: [{ namespace: "ekip", slug: "dev", error: "code_index_repo_missing" }],
    };
    const calls = renderAs("ADMIN", {
      "GET /api/v1/admin/code-search": { status: 200, body: searchStatus },
      "POST /api/v1/admin/code-search/rebuild": { status: 202, body: { queued: 12 } },
    });
    const box = await card("Kod araması");
    expect(within(box).getByText("1 hata")).toBeTruthy();
    expect(within(box).getByText("9 / 12")).toBeTruthy();
    expect(within(box).getByText("4.321")).toBeTruthy();
    expect(within(box).getByText(/ekip\/dev/)).toBeTruthy();
    expect(within(box).getByText("Repo diskte bulunamadı.")).toBeTruthy();
    fireEvent.click(within(box).getByRole("button", { name: "Dizini yeniden kur" }));
    expect(await screen.findByText(/12 repo kuyrukta/)).toBeTruthy();
    expect(calls.find((c) => c.method === "POST" && c.url === "/api/v1/admin/code-search/rebuild")!.body).toEqual({});
    cleanup();

    renderAs("AUDITOR", { "GET /api/v1/admin/code-search": { status: 200, body: { ...searchStatus, enabled: false } } });
    const off = await card("Kod araması");
    expect(within(off).getByText("kapalı")).toBeTruthy();
    expect(within(off).queryByRole("button")).toBeNull();
  });

  it("critical disk, write freeze, failed backup, e-mail off", async () => {
    renderAs("ADMIN", {
      "GET /api/v1/admin/system": {
        status: 200,
        body: status({
          storage: { totalBytes: 100 * GB, freeBytes: 5 * GB, usedPercent: 95, level: "critical", writeBlock: "write_freeze" },
          maintenance: { ...status().maintenance, lastBackup: run("backup", { status: "FAILED", summary: { error: "pg_dump failed (exit 1): connection refused" } }) },
          email: { enabled: false, smtp: null, last24h: { pending: 0, sent: 0, failed: 0 }, backlog: 0 },
        }),
      },
    });
    const disk = await card("Git depolama");
    expect(within(disk).getByText("%95 · kritik")).toBeTruthy();
    expect(within(disk).getByText("duraklatıldı (bakım)")).toBeTruthy();
    const backup = await card("Yedek");
    expect(within(backup).getByText("başarısız")).toBeTruthy();
    expect(within(backup).getByText("Veritabanı dökümü alınamadı. (pg_dump failed (exit 1): connection refused)")).toBeTruthy();
    const mail = await card("E-posta");
    expect(within(mail).getByText("kapalı")).toBeTruthy();
    expect(within(mail).queryByRole("button")).toBeNull();
  });

  it("shows open alerts with severity and text, and folds away the closed ones (ADR-056 §7)", async () => {
    renderAs("AUDITOR", {
      "GET /api/v1/admin/alerts": {
        status: 200,
        body: {
          open: [
            { id: "01a23d11-29bf-7198-a68b-b19e490783c1", kind: "backup", severity: "critical", openedAt: ago(90), resolvedAt: null, details: { lastFailed: true, lastSuccessAt: null } },
            { id: "01a23d11-29bf-7198-a68b-b19e490783c2", kind: "storage", severity: "warning", openedAt: ago(30), resolvedAt: null, details: { usedPercent: 83, storageFull: false } },
          ],
          recent: [{ id: "01a23d11-29bf-7198-a68b-b19e490783c3", kind: "email_failed", severity: "warning", openedAt: ago(600), resolvedAt: ago(300), details: { failed: 2 } }],
        },
      },
    });
    const box = await card("Alarmlar");
    expect(within(box).getByRole("heading", { name: "Açık alarmlar (2)" })).toBeTruthy();
    expect(within(box).getByText("Son yedek başarısız oldu. Henüz başarılı yedek yok.")).toBeTruthy();
    expect(within(box).getByText("Git deposu diski %83 dolu (uyarı eşiği %80).")).toBeTruthy();
    expect(within(box).getByText("kritik")).toBeTruthy();
    expect(within(box).getByText("Son 7 günde kapanan (1)")).toBeTruthy();
    expect(within(box).getByText("E-posta gönderilemiyor")).toBeTruthy();
  });

  it("says so when nothing is open", async () => {
    renderAs("ADMIN");
    const box = await card("Alarmlar");
    expect(within(box).getByRole("heading", { name: "Açık alarm yok" })).toBeTruthy();
    expect(within(box).queryByText(/kapanan/)).toBeNull();
  });
});

describe("security cards (ADR-074 §9)", () => {
  const source = (ecosystem: string, over: Record<string, unknown> = {}) => ({
    ecosystem,
    source: "upload",
    importedAt: ago(60),
    importedBy: "ayse",
    advisoryCount: 210345,
    lastAttemptAt: ago(60),
    lastError: null,
    stale: false,
    ...over,
  });
  const advisories = (over: Record<string, unknown> = {}) => ({
    sources: [source("npm"), source("PyPI", { importedAt: null, importedBy: null, source: null, advisoryCount: 0, stale: true, lastError: "advisory_download_http", lastErrorParams: { status: 503 } })],
    online: false,
    busy: false,
    ...over,
  });
  const summary = {
    items: [{ repository: "web/site", critical: 2, high: 1, moderate: 3, low: 0, unknown: 1, scannedAt: ago(5) }],
    scanned: 40,
  };

  it("ADMIN sees the data per ecosystem, the last error, and uploads an archive as the raw body", async () => {
    let busy = false;
    const calls = renderAs("ADMIN", {
      "GET /api/v1/admin/security/advisories": () => ({ status: 200, body: advisories({ busy }) }),
      "GET /api/v1/admin/security/summary": { status: 200, body: summary },
      "POST /api/v1/admin/security/advisories/PyPI/upload": () => {
        busy = true;
        return { status: 202, body: advisories({ busy }) };
      },
    });
    const box = await card("Güvenlik açığı veritabanı");
    expect(within(box).getByText("eksik")).toBeTruthy();
    expect(within(box).getByText("210.345")).toBeTruthy();
    expect(within(box).getByText(/Arşiv indirilemedi \(HTTP 503\)\./)).toBeTruthy();
    // without the online download there is no "Şimdi güncelle"
    expect(within(box).queryByRole("button", { name: "Şimdi güncelle" })).toBeNull();

    fireEvent.change(within(box).getByLabelText("Ekosistem"), { target: { value: "PyPI" } });
    const file = new File([new Uint8Array([0x50, 0x4b, 5, 6])], "all.zip", { type: "application/zip" });
    fireEvent.change(within(box).getByLabelText(/OSV arşivi/), { target: { files: [file] } });
    fireEvent.click(within(box).getByRole("button", { name: "Yükle ve içe aktar" }));
    expect(await within(box).findByText("PyPI arşivi yüklendi; içe aktarma arka planda sürüyor.")).toBeTruthy();
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.url).toBe("/api/v1/admin/security/advisories/PyPI/upload");
    expect(post.headers["Content-Type"]).toBe("application/zip");
    expect(within(box).getByText("güncelleniyor")).toBeTruthy();
    expect(within(box).getByRole("button", { name: "Yükle ve içe aktar" }).hasAttribute("disabled")).toBe(true);
  });

  it("with the online download ADMIN starts it; a refusal shows the API's reason", async () => {
    renderAs("ADMIN", {
      "GET /api/v1/admin/security/advisories": { status: 200, body: advisories({ online: true }) },
      "GET /api/v1/admin/security/summary": { status: 200, body: summary },
      "POST /api/v1/admin/security/advisories/sync": { status: 409, body: { message: "advisory_import_refused", detail: "advisory_busy" } },
    });
    const box = await card("Güvenlik açığı veritabanı");
    fireEvent.click(within(box).getByRole("button", { name: "Şimdi güncelle" }));
    expect(await within(box).findByText("Başka bir içe aktarma sürüyor; biraz sonra yeniden deneyin.")).toBeTruthy();
  });

  it("AUDITOR sees the summary only; repositories link to their security tab", async () => {
    renderAs("AUDITOR", {
      "GET /api/v1/admin/security/advisories": { status: 403, body: { message: "insufficient_role" } },
      "GET /api/v1/admin/security/summary": { status: 200, body: summary },
    });
    const box = await card("Bağımlılık uyarıları");
    expect(within(box).getByText("40 repo tarandı.")).toBeTruthy();
    const row = within(box).getByRole("link", { name: "web/site" });
    expect(row.getAttribute("href")).toBe("/web/site/security");
    expect(screen.queryByRole("region", { name: "Güvenlik açığı veritabanı" })).toBeNull();
    await waitFor(() => expect(within(box).getByText("4")).toBeTruthy());
  });
});

describe("SystemOverview in English (ADR-084)", () => {
  it("shows the counts and cards in English, with English number formatting", async () => {
    mockApi({
      "GET /api/v1/auth/session": { status: 200, body: sessionInfo({ role: "ADMIN", mfaEnabled: true }) },
      "GET /api/v1/admin/system": { status: 200, body: status({ counts: { users: { active: 1480, suspended: 3, deactivated: 1 }, projects: 21, repositories: { active: 312, trash: 4 }, openPullRequests: 37 } }) },
      "GET /api/v1/admin/alerts": { status: 200, body: { open: [], recent: [] } },
    });
    render(
      <LocaleProvider initial="en">
        <SessionProvider>
          <SystemOverview />
        </SessionProvider>
      </LocaleProvider>,
    );
    expect(await screen.findByText("active users · 3 suspended")).toBeTruthy();
    expect(screen.getByText("1,480")).toBeTruthy();
    expect(screen.getByText("repositories · 4 in trash")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "No open alerts" })).toBeTruthy();
    const storage = await card("Git storage");
    expect(within(storage).getByText("83% · warning")).toBeTruthy();
    expect(within(storage).getByText("Free")).toBeTruthy();
    expect(await card("Backup")).toBeTruthy();
    expect(await card("Repository integrity check")).toBeTruthy();
    const email = await card("Email");
    expect(within(email).getByRole("button", { name: "Send me a test email" })).toBeTruthy();
    expect(within(email).getByText("212 sent · 0 failed")).toBeTruthy();
  });
});
