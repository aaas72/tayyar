import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { AdminProjects } from "./admin-projects";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/admin/projects" }));

beforeEach(() => router.replace.mockReset());
afterEach(cleanup);

const project = (i: number) => ({
  id: `01a23d11-29bf-7198-a68b-${String(i).padStart(12, "0")}`,
  name: `Proje ${i}`,
  path: `proje-${i}`,
  description: i === 1 ? '<b>kalın değil</b>' : "",
  members: i + 1,
  repositories: i * 2,
  createdAt: new Date(Date.now() - i * 86_400_000).toISOString(),
});

function renderAs(role: string, routes: Parameters<typeof mockApi>[0] = {}) {
  const calls = mockApi({
    "GET /api/v1/auth/session": { status: 200, body: sessionInfo({ role, mfaEnabled: true }) },
    "GET /api/v1/admin/projects": (call) => {
      const q = new URL(call.url, "http://x").searchParams;
      const page = Number(q.get("page"));
      const items = q.get("q") === "yok" ? [] : page === 2 ? [project(51)] : [project(1), project(2)];
      return { status: 200, body: { items, page, pageSize: 50, total: q.get("q") === "yok" ? 0 : 51 } };
    },
    ...routes,
  });
  render(
    <SessionProvider>
      <AdminProjects />
    </SessionProvider>,
  );
  return calls;
}

describe("AdminProjects", () => {
  it("USER is sent away", async () => {
    const calls = renderAs("USER");
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/"));
    expect(calls.some((c) => c.url.startsWith("/api/v1/admin/projects"))).toBe(false);
  });

  it("AUDITOR sees projects with counts and links; text stays text", async () => {
    renderAs("AUDITOR");
    expect(await screen.findByText("51 proje")).toBeTruthy();
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    const link = within(rows[0]!).getByRole("link", { name: "Proje 1" });
    expect(link.getAttribute("href")).toBe("/proje-1");
    expect(within(rows[0]!).getAllByRole("cell").map((c) => c.textContent).slice(1, 3)).toEqual(["2", "2"]);
    expect(within(rows[0]!).getByText("<b>kalın değil</b>")).toBeTruthy();
  });

  it("search sends q and resets to page 1; paging; empty result", async () => {
    const calls = renderAs("ADMIN");
    await screen.findByText("51 proje");
    fireEvent.click(screen.getByRole("button", { name: /Sonraki/ }));
    expect(await screen.findByRole("link", { name: "Proje 51" })).toBeTruthy();
    expect(calls.at(-1)!.url).toContain("page=2");
    fireEvent.change(screen.getByRole("searchbox", { name: "Ad veya yol" }), { target: { value: " yok " } });
    fireEvent.submit(screen.getByRole("search", { name: "Proje ara" }));
    expect(await screen.findByText("Bu aramayla proje yok")).toBeTruthy();
    const url = new URL(calls.at(-1)!.url, "http://x");
    expect([url.searchParams.get("q"), url.searchParams.get("page")]).toEqual(["yok", "1"]);
  });
});
