import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { CiAdminView } from "./ci-admin-view";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }), usePathname: () => "/admin/ci" }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const now = new Date().toISOString();
const status = (extra: object = {}) => ({
  status: 200,
  body: {
    runnerTokenConfigured: true,
    runners: [
      { name: "runner-1", version: "0.1.0", maxJobs: 2, lastSeenAt: now, online: true },
      { name: "eski", version: "0.1.0", maxJobs: 1, lastSeenAt: now, online: false },
    ],
    queued: 3,
    running: 1,
    images: [
      { id: "01a23d11-29bf-7198-a68b-000000000001", pattern: "node:22*", note: "", createdBy: null, createdAt: now },
      { id: "01a23d11-29bf-7198-a68b-000000000002", pattern: "python:3.13*", note: "veri ekibi", createdBy: { username: "admin", displayName: "Yönetici" }, createdAt: now },
    ],
    ...extra,
  },
});
const wrap = () => render(<SessionProvider><CiAdminView /></SessionProvider>);

describe("CiAdminView (P12-11)", () => {
  it("ADMIN sees runners and the queue, adds a pattern and checks it first", async () => {
    const calls = mockApi({
      "GET /api/v1/auth/session": { status: 200, body: sessionInfo({ role: "ADMIN", mfaEnabled: true }) },
      "GET /api/v1/admin/ci": status(),
      "POST /api/v1/admin/ci/images": { status: 201, body: {} },
    });
    wrap();
    const runners = await screen.findByRole("region", { name: "Çalıştırıcılar" });
    expect(within(runners).getByText("Sırada 3 · çalışan 1")).toBeTruthy();
    expect(within(runners).getByText("Çevrimiçi")).toBeTruthy();
    expect(within(runners).getByText("Çevrimdışı")).toBeTruthy();
    expect(screen.getByText("kurulumla geldi")).toBeTruthy();
    const form = screen.getByRole("form", { name: "İmaj ekle" });
    fireEvent.change(within(form).getByLabelText("Desen"), { target: { value: "bad image!" } });
    fireEvent.submit(form);
    expect((await screen.findByRole("alert")).textContent).toContain("Geçersiz desen");
    fireEvent.change(within(form).getByLabelText("Desen"), { target: { value: "golang:1.23*" } });
    fireEvent.submit(form);
    expect(await screen.findByText("golang:1.23* eklendi.")).toBeTruthy();
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ pattern: "golang:1.23*", note: "" });
  });

  it("AUDITOR reads only; a missing runner token is explained", async () => {
    mockApi({
      "GET /api/v1/auth/session": { status: 200, body: sessionInfo({ role: "AUDITOR", mfaEnabled: true }) },
      "GET /api/v1/admin/ci": status({ runnerTokenConfigured: false, runners: [] }),
    });
    wrap();
    expect((await screen.findByText(/ayarlı değil/)).textContent).toContain("CI işleri sırada bekler");
    expect(screen.getByText("Henüz bağlanan çalıştırıcı yok.")).toBeTruthy();
    expect(screen.queryByRole("form")).toBeNull();
    expect(screen.queryByRole("button", { name: "Çıkar" })).toBeNull();
  });
});
