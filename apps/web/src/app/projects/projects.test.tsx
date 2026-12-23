import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/lib/session";
import { LocaleProvider } from "@/i18n";
import { syncCurrentLocale } from "@/i18n/dictionaries";
import { mockApi, sessionInfo } from "@/test-utils";
import { ProjectDetail } from "./[slug]/project-detail";
import { CreateProjectForm } from "./new/create-project-form";
import { ProjectList } from "./project-list";

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/projects",
  useParams: () => ({ slug: "odeme" }),
}));

beforeEach(() => {
  router.replace.mockReset();
  router.push.mockReset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const SELF = "00000000-0000-7000-8000-000000000001";
const OTHER = "00000000-0000-7000-8000-000000000002";
const OWNER2 = "00000000-0000-7000-8000-000000000003";
const session = (role = "USER") => ({ status: 200, body: sessionInfo({ role, id: SELF, mfaEnabled: true }) });
const wrap = (ui: React.ReactNode) => render(<SessionProvider>{ui}</SessionProvider>);

const project = (access: object) => ({
  id: "00000000-0000-7000-8000-0000000000p1".replace("p", "a"),
  slug: "odeme",
  name: "Ödeme Servisi",
  description: "",
  createdAt: new Date().toISOString(),
  access: { role: null, viaSystemRole: false, permissions: ["project.read"], overridePermissions: [], ...access },
});
const member = (userId: string, username: string, role: string) => ({
  userId,
  username,
  displayName: username.toUpperCase(),
  status: "ACTIVE",
  role,
  grantedAt: new Date().toISOString(),
});
const MEMBERS = [member(OWNER2, "veli", "OWNER"), member(SELF, "ayse", "MAINTAINER"), member(OTHER, "mehmet", "DEVELOPER")];

describe("ProjectList", () => {
  it("lists projects with the caller's role; only creators see the create link", async () => {
    for (const [role, canCreate] of [["USER", false], ["PROJECT_MANAGER", true], ["ADMIN", true]] as const) {
      mockApi({
        "GET /api/v1/auth/session": session(role),
        "GET /api/v1/projects": { status: 200, body: { items: [{ ...project({}), role: "DEVELOPER" }], page: 1, pageSize: 50, total: 1 } },
      });
      wrap(<ProjectList />);
      const row = await screen.findByTestId("project-odeme");
      expect(row.textContent).toContain("Ödeme Servisi");
      expect(row.textContent).toContain("Geliştirici");
      expect(screen.queryByRole("link", { name: "Yeni proje" }) !== null).toBe(canCreate);
      cleanup();
    }
  });

  it("searches as the user types", async () => {
    const calls = mockApi({
      "GET /api/v1/auth/session": session(),
      "GET /api/v1/projects": { status: 200, body: { items: [], page: 1, pageSize: 50, total: 0 } },
    });
    wrap(<ProjectList />);
    await screen.findByText("Görüntülenecek proje yok.");
    fireEvent.change(screen.getByLabelText("Proje ara"), { target: { value: "öde" } });
    await waitFor(() => expect(calls.some((c) => c.url.includes("q=%C3%B6de"))).toBe(true));
  });
});

describe("CreateProjectForm", () => {
  it("redirects USER and AUDITOR away", async () => {
    for (const role of ["USER", "AUDITOR"]) {
      mockApi({ "GET /api/v1/auth/session": session(role) });
      wrap(<CreateProjectForm />);
      await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/"));
      expect(screen.queryByRole("form", { name: "Proje oluştur" })).toBeNull();
      cleanup();
      router.replace.mockReset();
    }
  });

  it("creates a project and opens it; optional fields are left out", async () => {
    const calls = mockApi({
      "GET /api/v1/auth/session": session("PROJECT_MANAGER"),
      "POST /api/v1/projects": { status: 201, body: project({ role: "OWNER" }) },
    });
    wrap(<CreateProjectForm />);
    const form = await screen.findByRole("form", { name: "Proje oluştur" });
    fireEvent.change(within(form).getByLabelText("Proje adresi"), { target: { value: "odeme" } });
    fireEvent.change(within(form).getByLabelText("Proje adı"), { target: { value: " Ödeme Servisi " } });
    fireEvent.submit(form);
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/projects/odeme"));
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.body).toEqual({ slug: "odeme", name: "Ödeme Servisi" });
    expect(post.headers["X-CSRF-Token"]).toBe("csrf-token-from-session");
  });

  it("shows the API's reason when the slug is taken", async () => {
    mockApi({
      "GET /api/v1/auth/session": session("ADMIN"),
      "POST /api/v1/projects": { status: 409, body: { message: "slug_taken" } },
    });
    wrap(<CreateProjectForm />);
    const form = await screen.findByRole("form", { name: "Proje oluştur" });
    fireEvent.change(within(form).getByLabelText("Proje adresi"), { target: { value: "ayse" } });
    fireEvent.change(within(form).getByLabelText("Proje adı"), { target: { value: "x" } });
    fireEvent.submit(form);
    expect((await screen.findByRole("alert")).textContent).toBe("Bu adres kullanılıyor.");
    expect(router.push).not.toHaveBeenCalled();
  });
});

describe("ProjectDetail", () => {
  function renderDetail(access: object, routes: Parameters<typeof mockApi>[0] = {}, role = "USER") {
    const calls = mockApi({
      "GET /api/v1/auth/session": session(role),
      "GET /api/v1/projects/odeme": { status: 200, body: project(access) },
      "GET /api/v1/projects/odeme/members": { status: 200, body: MEMBERS },
      "GET /api/v1/repos": { status: 200, body: { items: [], page: 1, pageSize: 50, total: 0 } },
      ...routes,
    });
    wrap(<ProjectDetail />);
    return calls;
  }

  it("lists the project's repositories; MAINTAINER+ gets a create link", async () => {
    const calls = renderDetail({ role: "MAINTAINER", permissions: ["project.read", "member.manage", "repository.create"] });
    expect((await screen.findByRole("link", { name: "Bu projede yeni repo" })).getAttribute("href")).toBe("/repos/new?namespace=odeme");
    await screen.findByText("Görüntülenecek repo yok.");
    expect(calls.find((c) => c.url.startsWith("/api/v1/repos"))?.url).toContain("namespace=odeme");
    expect(screen.queryByRole("form", { name: "Proje ayarları" })).toBeNull();
    expect(screen.queryByRole("form", { name: "Projeyi sil" })).toBeNull();
  });

  it("OWNER edits the project and deletes it after typing the slug", async () => {
    vi.spyOn(window, "prompt");
    const calls = renderDetail(
      { role: "OWNER", permissions: ["project.read", "member.manage", "project.settings", "project.delete"] },
      {
        "PATCH /api/v1/projects/odeme": { status: 200, body: { ...project({ role: "OWNER", permissions: ["project.read", "project.settings"] }), name: "Yeni" } },
        "DELETE /api/v1/projects/odeme": { status: 204 },
      },
    );
    const settings = await screen.findByRole("form", { name: "Proje ayarları" });
    fireEvent.change(within(settings).getByLabelText("Proje adı"), { target: { value: " Yeni " } });
    fireEvent.submit(settings);
    await screen.findByText("Proje bilgileri kaydedildi.");
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ name: "Yeni", description: "" });

    const del = screen.getByRole("form", { name: "Projeyi sil" });
    fireEvent.change(within(del).getByRole("textbox"), { target: { value: "odeme" } });
    fireEvent.submit(del);
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/projects"));
    expect(calls.find((c) => c.method === "DELETE" && c.url === "/api/v1/projects/odeme")?.body).toEqual({});
    expect(window.prompt).not.toHaveBeenCalled();
  });

  it("a non-empty project cannot be deleted; an ADMIN override sends a reason", async () => {
    vi.spyOn(window, "prompt").mockReturnValue("Proje kapatıldı");
    const calls = renderDetail(
      { role: null, viaSystemRole: true, overridePermissions: ["member.manage", "project.delete"] },
      { "DELETE /api/v1/projects/odeme": { status: 409, body: { message: "project_not_empty" } } },
      "ADMIN",
    );
    const del = await screen.findByRole("form", { name: "Projeyi sil" });
    fireEvent.change(within(del).getByRole("textbox"), { target: { value: "odeme" } });
    fireEvent.submit(del);
    expect(await screen.findByText("Projede aktif repo var. Önce repoları silin veya taşıyın.")).toBeTruthy();
    expect(calls.find((c) => c.method === "DELETE")?.body).toEqual({ reason: "Proje kapatıldı" });
  });

  it("a MAINTAINER may only grant and touch lower roles", async () => {
    const calls = renderDetail(
      { role: "MAINTAINER", permissions: ["project.read", "member.manage"] },
      { "POST /api/v1/projects/odeme/members": { status: 201, body: member(OTHER, "zeynep", "REPORTER") } },
    );
    const form = await screen.findByRole("form", { name: "Üye ekle" });
    const options = [...within(form).getByLabelText("Rol").querySelectorAll("option")].map((o) => o.value);
    expect(options).toEqual(["DEVELOPER", "REPORTER"]);
    // OWNER row is read-only; DEVELOPER row is editable; own row offers "Ayrıl".
    expect(within(screen.getByTestId("member-veli")).queryByRole("button")).toBeNull();
    expect(within(screen.getByTestId("member-mehmet")).getByRole("button", { name: "Çıkar" })).toBeTruthy();
    expect(within(screen.getByTestId("member-ayse")).getByRole("button", { name: "Ayrıl" })).toBeTruthy();

    fireEvent.change(within(form).getByLabelText("Kullanıcı adı"), { target: { value: "zeynep" } });
    fireEvent.submit(form);
    expect((await screen.findByRole("status")).textContent).toBe("Üye eklendi.");
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ username: "zeynep", role: "REPORTER" });
  });

  it("a REPORTER sees members but no management controls", async () => {
    renderDetail({ role: "REPORTER" });
    await screen.findByTestId("member-veli");
    expect(screen.queryByRole("form", { name: "Üye ekle" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Çıkar" })).toBeNull();
    expect(screen.queryAllByRole("combobox")).toHaveLength(0);
  });

  it("an ADMIN override asks for a reason and sends it; cancelling sends nothing", async () => {
    const prompt = vi.spyOn(window, "prompt");
    const calls = renderDetail(
      { role: null, viaSystemRole: true, overridePermissions: ["member.manage"] },
      { "DELETE /api/v1/projects/odeme/members/00000000-0000-7000-8000-000000000002": { status: 204 } },
      "ADMIN",
    );
    // ADR-062: a quiet note instead of a yellow banner.
    expect(await screen.findByText(/Bu projenin üyesi değilsiniz: .*gerekçe istenir/)).toBeTruthy();
    const remove = within(screen.getByTestId("member-mehmet")).getByRole("button", { name: "Çıkar" });

    prompt.mockReturnValueOnce(null);
    fireEvent.click(remove);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);

    prompt.mockReturnValueOnce("Ayrılan çalışan, TKT-9");
    fireEvent.click(remove);
    await waitFor(() => expect(calls.find((c) => c.method === "DELETE")?.body).toEqual({ reason: "Ayrılan çalışan, TKT-9" }));
  });

  it("shows the last-OWNER refusal from the API", async () => {
    renderDetail(
      { role: "OWNER", permissions: ["project.read", "member.manage"] },
      { "POST /api/v1/projects/odeme/members/00000000-0000-7000-8000-000000000003/role": { status: 409, body: { message: "last_owner" } } },
    );
    const select = await screen.findByLabelText("veli rolü");
    fireEvent.change(select, { target: { value: "DEVELOPER" } });
    expect((await screen.findByRole("alert")).textContent).toBe("Projede en az bir aktif sahip kalmalı.");
  });

  it("a hidden or missing project shows one neutral message", async () => {
    mockApi({
      "GET /api/v1/auth/session": session(),
      "GET /api/v1/projects/odeme": { status: 404, body: { message: "not_found" } },
      "GET /api/v1/projects/odeme/members": { status: 404, body: { message: "not_found" } },
    });
    wrap(<ProjectDetail />);
    expect((await screen.findByRole("alert")).textContent).toContain("Proje bulunamadı ya da erişim yetkiniz yok.");
  });

  it("leaving asks for confirmation and returns to the list", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const calls = renderDetail(
      { role: "MAINTAINER", permissions: ["project.read", "member.manage"] },
      { "DELETE /api/v1/projects/odeme/members/00000000-0000-7000-8000-000000000001": { status: 204 } },
    );
    fireEvent.click(await within(await screen.findByTestId("member-ayse")).findByRole("button", { name: "Ayrıl" }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/projects"));
    expect(calls.find((c) => c.method === "DELETE")!.body).toEqual({});
  });
});

describe("Projects in English (ADR-084)", () => {
  afterEach(() => syncCurrentLocale("tr"));
  const english = (ui: React.ReactNode) =>
    render(
      <LocaleProvider initial="en">
        <SessionProvider>{ui}</SessionProvider>
      </LocaleProvider>,
    );

  it("the list's heading, search and columns are in English", async () => {
    mockApi({
      "GET /api/v1/auth/session": session("PROJECT_MANAGER"),
      "GET /api/v1/projects": { status: 200, body: { items: [{ ...project({}), role: null }], page: 1, pageSize: 50, total: 1 } },
    });
    english(<ProjectList />);
    const row = await screen.findByTestId("project-odeme");
    expect(row.textContent).toContain("Not a member");
    expect(screen.getByRole("heading", { name: /Your projects/ })).toBeTruthy();
    expect(screen.getByLabelText("Search projects")).toBeTruthy();
    expect(screen.getByRole("link", { name: "New project" })).toBeTruthy();
    expect(screen.getAllByRole("columnheader").map((th) => th.textContent)).toEqual(["Project", "Repositories", "Members", "Your role"]);
  });

  it("the project page: members, settings and the delete form in English", async () => {
    mockApi({
      "GET /api/v1/auth/session": session(),
      "GET /api/v1/projects/odeme": { status: 200, body: project({ role: "OWNER", permissions: ["project.read", "member.manage", "project.settings", "project.delete"] }) },
      "GET /api/v1/projects/odeme/members": { status: 200, body: MEMBERS },
      "GET /api/v1/repos": { status: 200, body: { items: [], page: 1, pageSize: 50, total: 0 } },
    });
    english(<ProjectDetail />);
    expect(await screen.findByRole("form", { name: "Project settings" })).toBeTruthy();
    expect(screen.getByRole("form", { name: "Delete project" })).toBeTruthy();
    expect(screen.getByLabelText('Type "odeme" to confirm')).toBeTruthy();
    expect(screen.getByRole("form", { name: "Add member" })).toBeTruthy();
    expect(within(screen.getByTestId("member-ayse")).getByText("(you)")).toBeTruthy();
    expect(within(screen.getByTestId("member-ayse")).getByRole("button", { name: "Leave" })).toBeTruthy();
    expect(within(screen.getByTestId("member-mehmet")).getByRole("button", { name: "Remove" })).toBeTruthy();
  });
});
