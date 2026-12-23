import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { DeletedRepos } from "../admin/repos/deleted-repos";
import { CreateRepoForm } from "./new/create-repo-form";
import { ReposPage } from "./repos-page";

const nav = vi.hoisted(() => ({ router: { replace: vi.fn(), push: vi.fn() }, search: new URLSearchParams() }));
vi.mock("next/navigation", () => ({
  useRouter: () => nav.router,
  usePathname: () => "/repos",
  useSearchParams: () => nav.search,
}));

beforeEach(() => {
  nav.router.replace.mockReset();
  nav.router.push.mockReset();
  nav.search = new URLSearchParams();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const session = (role = "USER") => ({ status: 200, body: sessionInfo({ role, mfaEnabled: true }) });
const wrap = (ui: React.ReactNode) => render(<SessionProvider>{ui}</SessionProvider>);
const item = (fullName: string, extra: object = {}) => ({
  id: `00000000-0000-7000-8000-${fullName.length.toString().padStart(12, "0")}`,
  namespace: fullName.split("/")[0],
  namespaceKind: "USER",
  slug: fullName.split("/")[1],
  fullName,
  description: "",
  defaultBranch: "main",
  isArchived: false,
  isEmpty: false,
  createdAt: new Date().toISOString(),
  ...extra,
});

describe("ReposPage", () => {
  it("lists repositories with archive, empty and template markers", async () => {
    mockApi({
      "GET /api/v1/auth/session": session(),
      "GET /api/v1/repos": { status: 200, body: { items: [item("ayse/demo", { isArchived: true, isEmpty: true, templateScope: "MEMBERS" })], page: 1, pageSize: 50, total: 1 } },
    });
    wrap(<ReposPage />);
    const row = await screen.findByTestId("repo-ayse/demo");
    expect(row.querySelector("a")?.getAttribute("href")).toBe("/ayse/demo");
    expect(row.textContent).toContain("Arşivlendi");
    expect(row.textContent).toContain("Boş");
    expect(row.textContent).toContain("Şablon");
    expect(screen.getByRole("link", { name: "Yeni repo" })).toBeTruthy();
  });
});

describe("CreateRepoForm", () => {
  const NS = [
    { path: "ayse", kind: "USER", name: "Ayşe" },
    { path: "odeme", kind: "PROJECT", name: "Ödeme" },
  ];

  it("offers only creatable namespaces, preselects ?namespace= and posts the form", async () => {
    nav.search = new URLSearchParams({ namespace: "odeme" });
    const calls = mockApi({
      "GET /api/v1/auth/session": session(),
      "GET /api/v1/namespaces/creatable": { status: 200, body: NS },
      "POST /api/v1/repos/odeme": { status: 201, body: { ...item("odeme/api"), access: {} } },
    });
    wrap(<CreateRepoForm />);
    const select = (await screen.findByLabelText("Sahip")) as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(["ayse", "odeme"]);
    expect(select.value).toBe("odeme");
    fireEvent.change(screen.getByLabelText("Repo adı"), { target: { value: "api" } });
    fireEvent.change(screen.getByLabelText("Açıklama"), { target: { value: "  Servis " } });
    // README is on by default (ADR-062)
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
    fireEvent.submit(screen.getByRole("form", { name: "Repo oluştur" }));
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith("/odeme/api"));
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ slug: "api", description: "Servis", defaultBranch: "main", initReadme: true });
  });

  const TEMPLATES = [
    { fullName: "web/kurumsal-site", description: "Şirket sitesi iskeleti", scope: "EVERYONE", defaultBranch: "main", pushedAt: null },
    { fullName: "ayse/notlar", description: "", scope: "MEMBERS", defaultBranch: "trunk", pushedAt: null },
  ];

  it("ADR-065: ?template= preselects a template; README and .gitignore give way to a note", async () => {
    nav.search = new URLSearchParams({ template: "web/kurumsal-site" });
    const calls = mockApi({
      "GET /api/v1/auth/session": session(),
      "GET /api/v1/namespaces/creatable": { status: 200, body: NS },
      "GET /api/v1/repo-templates": { status: 200, body: TEMPLATES },
      "POST /api/v1/repos/ayse": { status: 201, body: { ...item("ayse/site"), access: {} } },
    });
    wrap(<CreateRepoForm />);
    const select = (await screen.findByLabelText("Şablon")) as HTMLSelectElement;
    expect(select.value).toBe("web/kurumsal-site");
    expect([...select.querySelectorAll("optgroup")].map((g) => g.label)).toEqual(["Kurumsal şablonlar", "Erişiminiz olan şablonlar"]);
    expect(screen.getByTestId("template-note").textContent).toContain("web/kurumsal-site şablonunun main dalındaki dosyalarla");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByLabelText(".gitignore")).toBeNull();
    fireEvent.change(screen.getByLabelText("Repo adı"), { target: { value: "site" } });
    fireEvent.submit(screen.getByRole("form", { name: "Repo oluştur" }));
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith("/ayse/site"));
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ slug: "site", defaultBranch: "main", template: "web/kurumsal-site" });
  });

  it("ADR-065: without a template, a starter .gitignore goes with the README", async () => {
    const calls = mockApi({
      "GET /api/v1/auth/session": session(),
      "GET /api/v1/namespaces/creatable": { status: 200, body: NS },
      "GET /api/v1/repo-templates": { status: 200, body: TEMPLATES },
      "POST /api/v1/repos/ayse": { status: 201, body: { ...item("ayse/web"), access: {} } },
    });
    wrap(<CreateRepoForm />);
    expect(((await screen.findByLabelText("Şablon")) as HTMLSelectElement).value).toBe("");
    const gitignore = screen.getByLabelText(".gitignore") as HTMLSelectElement;
    expect([...gitignore.options].map((o) => o.value)).toEqual(["", "node", "python"]);
    fireEvent.change(gitignore, { target: { value: "node" } });
    fireEvent.change(screen.getByLabelText("Repo adı"), { target: { value: "web" } });
    fireEvent.submit(screen.getByRole("form", { name: "Repo oluştur" }));
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith("/ayse/web"));
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ slug: "web", defaultBranch: "main", initReadme: true, gitignore: "node" });
  });

  it("ADR-065: an unknown ?template= says so; no template list means no template field", async () => {
    nav.search = new URLSearchParams({ template: "gizli/sablon" });
    mockApi({
      "GET /api/v1/auth/session": session(),
      "GET /api/v1/namespaces/creatable": { status: 200, body: NS },
      "GET /api/v1/repo-templates": { status: 200, body: [] },
    });
    wrap(<CreateRepoForm />);
    expect(await screen.findByText("Şablon bulunamadı ya da erişiminiz yok: gizli/sablon")).toBeTruthy();
    expect(screen.queryByLabelText("Şablon")).toBeNull();
    expect(screen.getByRole("checkbox")).toBeTruthy();
  });

  it("shows the API error in Turkish", async () => {
    mockApi({
      "GET /api/v1/auth/session": session(),
      "GET /api/v1/namespaces/creatable": { status: 200, body: NS },
      "POST /api/v1/repos/ayse": { status: 409, body: { message: "slug_taken" } },
    });
    wrap(<CreateRepoForm />);
    fireEvent.change(await screen.findByLabelText("Repo adı"), { target: { value: "demo" } });
    fireEvent.submit(screen.getByRole("form", { name: "Repo oluştur" }));
    expect(await screen.findByText("Bu adres kullanılıyor.")).toBeTruthy();
  });
});

describe("DeletedRepos", () => {
  const deleted = {
    id: "00000000-0000-7000-8000-0000000000d1",
    fullName: "ayse/eski",
    description: "",
    deletedAt: new Date().toISOString(),
    purgeAfter: new Date(Date.now() + 30 * 86_400_000).toISOString(),
  };

  it("sends non-admins away", async () => {
    mockApi({ "GET /api/v1/auth/session": session("USER") });
    wrap(<DeletedRepos />);
    await waitFor(() => expect(nav.router.replace).toHaveBeenCalled());
  });

  it("restores with a reason; cancelling the prompt sends nothing", async () => {
    const calls = mockApi({
      "GET /api/v1/auth/session": session("ADMIN"),
      "GET /api/v1/admin/repos/deleted": { status: 200, body: [deleted] },
      [`POST /api/v1/admin/repos/${deleted.id}/restore`]: { status: 200, body: { ...item("ayse/eski"), access: {} } },
    });
    vi.spyOn(window, "prompt").mockReturnValueOnce(null).mockReturnValueOnce("Yanlışlıkla silindi");
    wrap(<DeletedRepos />);
    await screen.findByTestId("deleted-ayse/eski");
    fireEvent.click(screen.getByRole("button", { name: "Geri yükle" }));
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Geri yükle" }));
    expect((await screen.findByRole("link", { name: "ayse/eski" })).getAttribute("href")).toBe("/ayse/eski");
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ reason: "Yanlışlıkla silindi" });
  });
});
