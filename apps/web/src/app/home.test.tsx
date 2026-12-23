import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/lib/session";
import { LocaleProvider } from "@/i18n";
import { syncCurrentLocale } from "@/i18n/dictionaries";
import { mockApi, sessionInfo } from "@/test-utils";
import { Home } from "./home";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }), usePathname: () => "/" }));

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const renderHome = (mfaEnabled: boolean) => {
  mockApi({
    "GET /api/v1/auth/session": { status: 200, body: sessionInfo({ role: "USER", mfaEnabled }) },
    "GET /api/v1/repos": { status: 200, body: { items: [], page: 1, pageSize: 50, total: 0 } },
    "GET /api/v1/user/issues": { status: 200, body: { items: [], page: 1, pageSize: 25, total: 0 } },
  });
  render(
    <SessionProvider>
      <Home />
    </SessionProvider>,
  );
};

/** ADR-055 §4: the MFA suggestion can be hidden on this device. */
describe("Home MFA suggestion", () => {
  it("is shown without MFA, hidden with Gizle and stays hidden", async () => {
    renderHome(false);
    expect(await screen.findByText(/Öneri: hesabınızı/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Gizle" }));
    expect(screen.queryByText(/Öneri: hesabınızı/)).toBeNull();
    expect(window.localStorage.getItem("tayyar_mfa_hint_hidden")).toBe("1");
    cleanup();
    renderHome(false);
    await screen.findByText(/Hoş geldiniz/);
    expect(screen.queryByText(/Öneri: hesabınızı/)).toBeNull();
  });

  it("is not shown when MFA is on", async () => {
    renderHome(true);
    await screen.findByText(/Hoş geldiniz/);
    expect(screen.queryByText(/Öneri: hesabınızı/)).toBeNull();
  });
});

const repoItem = (slug: string, pushedAt: string | null) => ({
  id: `00000000-0000-7000-8000-0000000000${slug.length}${slug.charCodeAt(0) % 10}`,
  namespace: "ayse",
  namespaceKind: "USER",
  slug,
  fullName: `ayse/${slug}`,
  description: "",
  defaultBranch: "main",
  isArchived: false,
  isEmpty: pushedAt === null,
  createdAt: "2026-12-01T10:00:00.000Z",
  pushedAt,
});

const renderDashboard = (role: string, repos: unknown[], extra: Record<string, { status: number; body?: unknown }> = {}) => {
  mockApi({
    "GET /api/v1/auth/session": { status: 200, body: sessionInfo({ role, mfaEnabled: true }) },
    "GET /api/v1/repos": { status: 200, body: { items: repos, page: 1, pageSize: 50, total: repos.length } },
    "GET /api/v1/user/issues": { status: 200, body: { items: [], page: 1, pageSize: 25, total: 0 } },
    "GET /api/v1/notifications": { status: 200, body: { items: [], page: 1, pageSize: 25, total: 0 } },
    ...extra,
  });
  render(
    <SessionProvider>
      <Home />
    </SessionProvider>,
  );
};

/** ADR-062: the dashboard leads with what waits for the user and their latest work. */
describe("Home dashboard", () => {
  it("lists unread notifications as waiting work and the repositories pushed last, newest first", async () => {
    renderDashboard("USER", [repoItem("eski", "2026-12-01T10:00:00.000Z"), repoItem("bos", null), repoItem("yeni", "2026-12-10T10:00:00.000Z")], {
      "GET /api/v1/notifications": {
        status: 200,
        body: {
          items: [
            {
              id: "00000000-0000-7000-8000-000000000101",
              type: "pull_request.review_requested",
              repository: "ayse/yeni",
              subject: { kind: "pull_request", number: 4, title: "Giriş sayfası" },
              actor: "mehmet",
              readAt: null,
              createdAt: "2026-12-10T11:00:00.000Z",
            },
          ],
          page: 1,
          pageSize: 25,
          total: 1,
        },
      },
    });
    const waiting = await screen.findByRole("region", { name: "Sizi bekleyenler" });
    expect((await within(waiting).findByRole("link", { name: "Giriş sayfası" })).getAttribute("href")).toBe("/ayse/yeni/pull/4");
    const recent = await screen.findByRole("region", { name: "Son çalışılan repolar" });
    expect(within(recent).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/ayse/yeni", "/ayse/eski"]);
    expect(screen.queryByText("Başlarken")).toBeNull();
    expect(screen.queryByText("Sistem durumu")).toBeNull();
  });

  it("offers first steps only without repositories; says when nothing waits", async () => {
    renderDashboard("USER", []);
    expect(await screen.findByText("Başlarken")).toBeTruthy();
    expect(await screen.findByText("Şu an sizi bekleyen bir şey yok.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Son çalışılan repolar" })).toBeNull();
  });

  it("shows the system status to ADMIN only", async () => {
    renderDashboard("ADMIN", []);
    expect(await screen.findByText("Sistem durumu")).toBeTruthy();
  });
});

/** ADR-084: the dashboard follows the chosen language. */
describe("Home in English", () => {
  afterEach(() => syncCurrentLocale("tr"));

  it("greets, suggests MFA and shows the sections in English", async () => {
    mockApi({
      "GET /api/v1/auth/session": { status: 200, body: sessionInfo({ role: "USER", mfaEnabled: false }) },
      "GET /api/v1/repos": { status: 200, body: { items: [], page: 1, pageSize: 50, total: 0 } },
      "GET /api/v1/user/issues": { status: 200, body: { items: [], page: 1, pageSize: 25, total: 0 } },
      "GET /api/v1/notifications": { status: 200, body: { items: [], page: 1, pageSize: 25, total: 0 } },
    });
    render(
      <LocaleProvider initial="en">
        <SessionProvider>
          <Home />
        </SessionProvider>
      </LocaleProvider>,
    );
    expect(await screen.findByRole("heading", { name: "Welcome, Ayşe Yılmaz." })).toBeTruthy();
    expect(screen.getByText(/Signed in as ayse/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Your profile and contributions" }).getAttribute("href")).toBe("/ayse");
    expect(screen.getByText(/Tip: protect your account with/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Hide" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Your repositories" })).toBeTruthy();
    expect(screen.getByPlaceholderText("Find a repository…")).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "Getting started" })).toBeTruthy();
    expect(screen.getByText("Create a personal or project repository.")).toBeTruthy();
    expect(await screen.findByText("Nothing is waiting for you right now.")).toBeTruthy();
  });
});
