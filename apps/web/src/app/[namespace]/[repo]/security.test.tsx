import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { osvHref } from "@/lib/security";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { SecurityView } from "./security/security-view";

const nav = vi.hoisted(() => ({ router: { replace: vi.fn(), push: vi.fn() } }));
vi.mock("next/navigation", () => ({
  useRouter: () => nav.router,
  usePathname: () => "/ayse/demo/security",
  useParams: () => ({ namespace: "ayse", repo: "demo" }),
  useSearchParams: () => new URLSearchParams(),
}));

beforeEach(() => nav.router.push.mockReset());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const R = "/api/v1/repos/ayse/demo";
const now = new Date().toISOString();
const XSS = '<img src=x onerror="alert(1)">';
const session = { status: 200, body: sessionInfo({ mfaEnabled: true }) };
const repoBody = (permissions: string[]) => ({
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
  openSecurityAlerts: 2,
  access: { role: "MAINTAINER", viaSystemRole: false, permissions, overridePermissions: [] },
  cloneUrls: { https: "http://127.0.0.1:3000/ayse/demo.git", ssh: null },
});
const alert = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  state: "open",
  severity: "critical",
  ecosystem: "npm",
  packageName: "lodash",
  versions: ["4.17.15"],
  fixedVersion: "4.17.21",
  manifestPath: "package-lock.json",
  advisory: { id: "GHSA-p6mc-m468-83gw", aliases: ["CVE-2020-8203"], summary: "Prototype pollution", malicious: false },
  createdAt: now,
  updatedAt: now,
  fixedAt: null,
  dismissed: null,
  ...over,
});
const list = (items: object[], over: Record<string, unknown> = {}) => ({
  items,
  page: 1,
  pageSize: 50,
  total: items.length,
  counts: { open: 2, fixed: 1, dismissed: 1 },
  severities: { critical: 1, high: 0, moderate: 1, low: 0, unknown: 0 },
  scan: {
    state: "ready",
    scannedAt: now,
    commit: "a".repeat(40),
    manifests: [
      { path: "package-lock.json", ecosystem: "npm", packages: 120, error: null },
      { path: "legacy/yarn.lock", ecosystem: "npm", packages: 0, error: "invalid" },
    ],
    error: null,
  },
  database: [
    { ecosystem: "npm", importedAt: now, stale: false },
    { ecosystem: "PyPI", importedAt: now, stale: false },
  ],
  viewer: { canManage: true },
  ...over,
});

function renderView(routes: Parameters<typeof mockApi>[0], permissions = ["repository.read", "security_alert.manage"]) {
  const calls = mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: { status: 200, body: repoBody(permissions) }, ...routes });
  render(
    <SessionProvider>
      <SecurityView />
    </SessionProvider>,
  );
  return calls;
}

describe("SecurityView (ADR-074 §9)", () => {
  it("lists alerts with severity, versions, fix, advisory links and the skipped files; texts are never HTML", async () => {
    renderView({
      [`GET ${R}/security/alerts`]: {
        status: 200,
        body: list([
          alert("00000000-0000-7000-8000-000000000101", { advisory: { id: "MAL-2026-1", aliases: ["javascript:alert(1)"], summary: XSS, malicious: true }, packageName: XSS }),
          alert("00000000-0000-7000-8000-000000000102", { severity: "moderate", packageName: "minimist", versions: ["1.2.0", "1.2.5"], fixedVersion: null }),
        ]),
      },
    });
    const rows = within(await screen.findByRole("list", { name: "Uyarılar" })).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText("Kritik")).toBeTruthy();
    expect(within(rows[0]!).getByText("Zararlı paket")).toBeTruthy();
    // package name and summary come from lock files and advisory data: text only
    expect(within(rows[0]!).getAllByText(XSS)).toHaveLength(2);
    expect(document.querySelector("img")).toBeNull();
    // a link only for ids that look like ids
    expect(within(rows[0]!).getByRole("link", { name: "MAL-2026-1" }).getAttribute("href")).toBe("https://osv.dev/vulnerability/MAL-2026-1");
    expect(within(rows[0]!).queryByRole("link", { name: "javascript:alert(1)" })).toBeNull();
    expect(within(rows[1]!).getByText("Orta")).toBeTruthy();
    expect(within(rows[1]!).getByText("1.2.0, 1.2.5")).toBeTruthy();
    expect(within(rows[1]!).getByText("düzeltme yok")).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "Okunamayan dosyalar" })).getByText("legacy/yarn.lock")).toBeTruthy();
    const filters = screen.getByRole("group", { name: "Duruma göre süz" });
    expect(within(filters).getByRole("button", { name: /Açık/ }).getAttribute("aria-pressed")).toBe("true");
    expect(within(filters).getByRole("button", { name: /Kapatıldı/ }).textContent).toContain("1");
  });

  it("a maintainer dismisses with a reason and a note", async () => {
    let dismissed = false;
    const calls = renderView({
      [`GET ${R}/security/alerts`]: () => ({ status: 200, body: list(dismissed ? [] : [alert("00000000-0000-7000-8000-000000000101")]) }),
      [`POST ${R}/security/alerts/00000000-0000-7000-8000-000000000101/dismiss`]: () => {
        dismissed = true;
        return { status: 201, body: alert("00000000-0000-7000-8000-000000000101", { state: "dismissed" }) };
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Kapat" }));
    const form = screen.getByRole("form", { name: "lodash uyarısını kapat" });
    fireEvent.change(within(form).getByLabelText("Gerekçe"), { target: { value: "risk_accepted" } });
    fireEvent.change(within(form).getByLabelText("Not (isteğe bağlı)"), { target: { value: "  iç ağda  " } });
    fireEvent.click(within(form).getByRole("button", { name: "Uyarıyı kapat" }));
    expect(await screen.findByText("Açık uyarı yok.")).toBeTruthy();
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.body).toEqual({ dismissedReason: "risk_accepted", note: "iç ağda" });
  });

  it("readers see no actions; dismissed alerts show who, why and the note", async () => {
    renderView(
      {
        [`GET ${R}/security/alerts`]: {
          status: 200,
          body: list([alert("00000000-0000-7000-8000-000000000101", { state: "dismissed", dismissed: { reason: "no_fix", note: XSS, by: "mehmet", at: now } })], { viewer: { canManage: false } }),
        },
      },
      ["repository.read"],
    );
    const row = within(await screen.findByRole("list", { name: "Uyarılar" })).getByRole("listitem");
    expect(within(row).getByText(/mehmet kapattı \(Düzeltme yok\)/)).toBeTruthy();
    expect(within(row).getByText(XSS)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Kapat" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Yeniden aç" })).toBeNull();
  });

  it("a maintainer reopens a dismissed alert; switching filters asks the API", async () => {
    const calls = renderView({
      [`GET ${R}/security/alerts`]: { status: 200, body: list([alert("00000000-0000-7000-8000-000000000101", { state: "dismissed", dismissed: { reason: "not_used", note: null, by: "ayse", at: now } })]) },
      [`POST ${R}/security/alerts/00000000-0000-7000-8000-000000000101/reopen`]: { status: 201, body: alert("00000000-0000-7000-8000-000000000101") },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Yeniden aç" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/reopen"))).toBe(true));
    fireEvent.click(within(screen.getByRole("group", { name: "Duruma göre süz" })).getByRole("button", { name: /Düzeldi/ }));
    await waitFor(() => expect(calls.some((c) => c.url.includes("state=fixed"))).toBe(true));
  });

  it("explains a missing advisory database and a repository not scanned yet", async () => {
    renderView({
      [`GET ${R}/security/alerts`]: {
        status: 200,
        body: list([], { scan: null, counts: { open: 0, fixed: 0, dismissed: 0 }, database: [{ ecosystem: "npm", importedAt: null, stale: false }, { ecosystem: "PyPI", importedAt: null, stale: false }] }),
      },
    });
    expect(await screen.findByText(/Güvenlik açığı veritabanı henüz yüklenmedi/)).toBeTruthy();
    expect(screen.getByText(/henüz taranmadı/)).toBeTruthy();
  });

  it("osvHref accepts advisory ids only", () => {
    expect(osvHref("GHSA-p6mc-m468-83gw")).toBe("https://osv.dev/vulnerability/GHSA-p6mc-m468-83gw");
    expect(osvHref("PYSEC-2021-1")).toBe("https://osv.dev/vulnerability/PYSEC-2021-1");
    expect(osvHref("javascript:alert(1)")).toBeNull();
    expect(osvHref("../x")).toBeNull();
  });
});
