import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { AuditView, filterQuery } from "./audit-view";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/admin/audit" }));

beforeEach(() => router.replace.mockReset());
afterEach(cleanup);

const entry = (seq: number, over: Record<string, unknown> = {}) => ({
  seq: String(seq),
  occurredAt: new Date(Date.now() - seq * 60_000).toISOString(),
  actorType: "USER",
  actorId: "00000000-0000-7000-8000-000000000002",
  actorUsername: "mehmet",
  action: "auth.login_succeeded",
  targetType: null,
  targetId: null,
  adminOverride: false,
  namespaceId: null,
  repositoryId: null,
  ip: "192.0.2.7",
  userAgent: "Firefox",
  requestId: "req-1",
  metadata: {},
  sealed: true,
  ...over,
});
const chain = (over: Record<string, unknown> = {}) => ({
  lastSealedSeq: "40",
  lastSealedAt: new Date().toISOString(),
  unsealed: 3,
  anchorFileConfigured: true,
  lastVerification: null,
  ...over,
});
const verify = (over: Record<string, unknown> = {}) => ({
  ok: true,
  checked: 40,
  lastSeq: "40",
  firstBadSeq: null,
  reason: null,
  late: 0,
  anchors: { configured: true, checked: 2, unreadable: false, findings: [] },
  ...over,
});

function renderAs(role: string, routes: Parameters<typeof mockApi>[0] = {}) {
  const calls = mockApi({
    "GET /api/v1/auth/session": { status: 200, body: sessionInfo({ role, mfaEnabled: true }) },
    "GET /api/v1/admin/audit-logs": { status: 200, body: { items: [entry(2), entry(1, { sealed: false, action: "repository.created" })], nextBefore: null } },
    "GET /api/v1/admin/audit-logs/chain": { status: 200, body: chain() },
    ...routes,
  });
  render(
    <SessionProvider>
      <AuditView />
    </SessionProvider>,
  );
  return calls;
}

describe("filterQuery", () => {
  it("keeps only non-empty, trimmed filters", () => {
    expect(filterQuery({ action: " auth. ", actor: "", repository: "a/b", from: "", to: "2026-12-01" }, { format: "csv" })).toBe(
      "format=csv&action=auth.&repository=a%2Fb&to=2026-12-01",
    );
  });
});

describe("AuditView", () => {
  it("USER and PROJECT_MANAGER are sent away and nothing is loaded", async () => {
    for (const role of ["USER", "PROJECT_MANAGER"]) {
      const calls = renderAs(role);
      await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/"));
      expect(calls.some((c) => c.url.startsWith("/api/v1/admin/audit-logs"))).toBe(false);
      cleanup();
      router.replace.mockReset();
    }
  });

  it("AUDITOR sees records, seal state and the chain card", async () => {
    renderAs("AUDITOR");
    const rows = await screen.findAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText("auth.login_succeeded")).toBeTruthy();
    expect(within(rows[0]!).getByTitle("Hash zincirine mühürlendi")).toBeTruthy();
    expect(within(rows[1]!).getByText("bekliyor")).toBeTruthy();
    expect(await screen.findByText("3 kayıt")).toBeTruthy();
    expect(screen.getByText("Ayarlı")).toBeTruthy();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("metadata and user agent are shown as text, never as HTML", async () => {
    const evil = '<img src=x onerror="alert(1)">';
    renderAs("ADMIN", {
      "GET /api/v1/admin/audit-logs": { status: 200, body: { items: [entry(5, { userAgent: evil, metadata: { name: evil } })], nextBefore: null } },
    });
    const row = await screen.findByRole("listitem");
    expect(row.querySelector("img")).toBeNull();
    expect(within(row).getByText(evil)).toBeTruthy();
    expect(row.querySelector("pre")!.textContent).toContain('"name": "<img src=x onerror=\\"alert(1)\\">"');
  });

  it("filters are sent to the list and to both export links", async () => {
    const calls = renderAs("ADMIN");
    const form = await screen.findByRole("form", { name: "Audit filtresi" });
    fireEvent.change(within(form).getByLabelText("Eylem"), { target: { value: "auth." } });
    fireEvent.change(within(form).getByLabelText("Kullanıcı adı"), { target: { value: "mehmet" } });
    fireEvent.change(within(form).getByLabelText("Başlangıç"), { target: { value: "2026-12-01" } });
    fireEvent.submit(form);
    await waitFor(() => expect(calls.filter((c) => c.url.startsWith("/api/v1/admin/audit-logs?")).at(-1)?.url).toBe("/api/v1/admin/audit-logs?action=auth.&actor=mehmet&from=2026-12-01"));
    const csv = screen.getByRole("link", { name: "CSV" });
    expect(csv.getAttribute("href")).toBe("/api/v1/admin/audit-logs/export?format=csv&action=auth.&actor=mehmet&from=2026-12-01");
    expect(csv.hasAttribute("download")).toBe(true);
    expect(screen.getByRole("link", { name: "NDJSON" }).getAttribute("href")).toContain("format=ndjson&action=auth.");
  });

  it("loads older records with the cursor and appends them", async () => {
    const calls = renderAs("ADMIN", {
      "GET /api/v1/admin/audit-logs": (call) =>
        call.url.includes("before=2")
          ? { status: 200, body: { items: [entry(1)], nextBefore: null } }
          : { status: 200, body: { items: [entry(3), entry(2)], nextBefore: "2" } },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Daha eski kayıtlar" }));
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(3));
    expect(calls.some((c) => c.url === "/api/v1/admin/audit-logs?before=2")).toBe(true);
    expect(screen.queryByRole("button", { name: "Daha eski kayıtlar" })).toBeNull();
  });

  it("verify now: a clean chain", async () => {
    renderAs("AUDITOR", { "POST /api/v1/admin/audit-logs/verify": { status: 200, body: verify() } });
    await screen.findByText("3 kayıt"); // the button is enabled once the chain status is in
    fireEvent.click(screen.getByRole("button", { name: "Şimdi doğrula" }));
    expect((await screen.findByText(/Zincir sağlam/)).textContent).toContain("40 mühürlü kayıt doğrulandı, 2 çapa eşleşti");
  });

  it("verify now: every problem is listed", async () => {
    renderAs("ADMIN", {
      "POST /api/v1/admin/audit-logs/verify": {
        status: 200,
        body: verify({ ok: false, firstBadSeq: "17", reason: "hash_mismatch", late: 2, anchors: { configured: true, checked: 2, unreadable: false, findings: [{ seq: "30", problem: "mismatch" }, { seq: "99", problem: "missing" }] } }),
      },
    });
    await screen.findByText("3 kayıt"); // the button is enabled once the chain status is in
    fireEvent.click(screen.getByRole("button", { name: "Şimdi doğrula" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("İlk bozuk kayıt: 17 (kayıt değiştirilmiş veya önceki bir kayıt silinmiş)");
    expect(alert.textContent).toContain("mühürsüz 2 kayıt");
    expect(alert.textContent).toContain("Çapa 30: kayıttaki hash çapayla eşleşmiyor");
    expect(alert.textContent).toContain("Çapa 99: bu sıra numaralı mühürlü kayıt yok");
  });

  it("warns when no anchor file is configured", async () => {
    renderAs("AUDITOR", { "GET /api/v1/admin/audit-logs/chain": { status: 200, body: chain({ anchorFileConfigured: false }) } });
    expect((await screen.findByText(/AUDIT_ANCHOR_FILE/)).textContent).toContain("ayarlı değil");
  });
});
