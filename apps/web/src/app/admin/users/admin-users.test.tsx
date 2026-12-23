import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { AdminUsers } from "./admin-users";
import { LocaleProvider } from "@/i18n";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/admin/users" }));

beforeEach(() => router.replace.mockReset());
afterEach(cleanup);

const SELF_ID = "00000000-0000-7000-8000-000000000001";
const user = (over: Partial<Record<string, unknown>>) => ({
  id: "00000000-0000-7000-8000-000000000002",
  username: "mehmet",
  email: "mehmet@example.test",
  displayName: "Mehmet Kaya",
  systemRole: "USER",
  status: "ACTIVE",
  activated: true,
  mfaEnabled: false,
  createdAt: new Date().toISOString(),
  lastLoginAt: null,
  ...over,
});
const list = (items: unknown[], total = items.length, page = 1) => ({ items, page, pageSize: 50, total, counts: { all: total, active: total, invited: 0, suspended: 0 } });
/** Opens the "Yeni kullanıcı" side panel and returns its form. */
const openForm = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Yeni kullanıcı" }));
  return screen.findByRole("form", { name: "Kullanıcı oluştur" });
};
const action = (row: HTMLElement, name: string) => within(row).getByRole("button", { name, hidden: true });

function renderAs(role: string, routes: Parameters<typeof mockApi>[0] = {}) {
  const calls = mockApi({
    "GET /api/v1/auth/session": { status: 200, body: sessionInfo({ role, id: SELF_ID, mfaEnabled: true }) },
    "GET /api/v1/admin/users": { status: 200, body: list([user({ id: SELF_ID, username: "admin", systemRole: "ADMIN" }), user({})]) },
    ...routes,
  });
  render(
    <SessionProvider>
      <AdminUsers />
    </SessionProvider>,
  );
  return calls;
}

describe("AdminUsers", () => {
  it("is not shown to non-ADMIN roles and never loads the list", async () => {
    for (const role of ["USER", "PROJECT_MANAGER", "AUDITOR"]) {
      const calls = renderAs(role);
      await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/"));
      expect(screen.queryByRole("form", { name: "Kullanıcı oluştur" })).toBeNull();
      expect(calls.some((c) => c.url.startsWith("/api/v1/admin/users"))).toBe(false);
      cleanup();
      router.replace.mockReset();
    }
  });

  it("creates a user and shows the activation link once", async () => {
    const link = "http://127.0.0.1:3000/setup-password#token=abc";
    const calls = renderAs("ADMIN", {
      "POST /api/v1/admin/users": {
        status: 201,
        body: { user: user({ username: "zeynep", activated: false }), link: { url: link, emailedTo: null, purpose: "ACTIVATION", expiresAt: new Date().toISOString() } },
      },
    });
    const form = await openForm();
    expect(screen.getByRole("dialog", { name: "Yeni kullanıcı" })).toBeTruthy();
    fireEvent.change(within(form).getByLabelText("Kullanıcı adı"), { target: { value: "zeynep" } });
    fireEvent.change(within(form).getByLabelText("E-posta"), { target: { value: "zeynep@example.test" } });
    fireEvent.change(within(form).getByLabelText("Ad soyad"), { target: { value: "Zeynep Demir" } });
    fireEvent.change(within(form).getByLabelText("Rol"), { target: { value: "PROJECT_MANAGER" } });
    fireEvent.submit(form);
    expect((await screen.findByTestId("one-time-secret")).textContent).toBe(link);
    // The panel closes; the result stays above the list.
    expect(screen.queryByRole("dialog")).toBeNull();
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.body).toEqual({ username: "zeynep", email: "zeynep@example.test", displayName: "Zeynep Demir", systemRole: "PROJECT_MANAGER" });
    expect(post.headers["X-CSRF-Token"]).toBe("csrf-token-from-session");

    expect(screen.getByText(/“zeynep” kullanıcı adıyla giriş yapar/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Bağlantıyı kopyala" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "İlettim, gizle" }));
    expect(screen.queryByTestId("one-time-secret")).toBeNull();
  });

  it("with e-mail set up: says the invitation was sent, and can still show a link (ADR-053)", async () => {
    const created = user({ id: "00000000-0000-7000-8000-0000000000c1", username: "zeynep", activated: false });
    const shown = "http://127.0.0.1:3000/setup-password#token=xyz";
    const calls = renderAs("ADMIN", {
      "GET /api/v1/auth/features": { status: 200, body: { passwordResetByEmail: true } },
      "POST /api/v1/admin/users": {
        status: 201,
        body: { user: created, link: { url: null, emailedTo: "zeynep@example.test", purpose: "ACTIVATION", expiresAt: new Date().toISOString() } },
      },
      [`POST /api/v1/admin/users/${created.id}/password-reset`]: {
        status: 201,
        body: { url: shown, emailedTo: null, purpose: "ACTIVATION", expiresAt: new Date().toISOString() },
      },
    });
    const form = await openForm();
    expect(await screen.findByText(/davet e-postası gider/)).toBeTruthy();
    expect(within(form).getByRole("button", { name: "Oluştur ve davet et" })).toBeTruthy();
    fireEvent.change(within(form).getByLabelText("Kullanıcı adı"), { target: { value: "zeynep" } });
    fireEvent.change(within(form).getByLabelText("E-posta"), { target: { value: "zeynep@example.test" } });
    fireEvent.change(within(form).getByLabelText("Ad soyad"), { target: { value: "Zeynep Demir" } });
    fireEvent.submit(form);
    expect(await screen.findByText("Davet e-postası gönderildi")).toBeTruthy();
    expect(screen.getByText(/zeynep@example.test adresine/)).toBeTruthy();
    expect(screen.queryByTestId("one-time-secret")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "E-posta ulaşmazsa: bağlantıyı göster" }));
    expect((await screen.findByTestId("one-time-secret")).textContent).toBe(shown);
    const reset = calls.find((c) => c.url.endsWith("/password-reset"))!;
    expect(reset.body).toEqual({ delivery: "link" });
  });

  it("offers no actions on the admin's own row", async () => {
    renderAs("ADMIN");
    const self = await screen.findByTestId("user-admin");
    expect(within(self).queryAllByRole("button", { hidden: true })).toHaveLength(0);
    expect(within(self).queryByLabelText("admin işlemleri")).toBeNull();
    expect(within(self).getByText("(siz)")).toBeTruthy();
    const other = screen.getByTestId("user-mehmet");
    expect(within(other).getByLabelText("mehmet işlemleri")).toBeTruthy();
    expect(action(other, "Askıya al")).toBeTruthy();
  });

  it("shows state as words and filters by it with counts (ADR-055 §3)", async () => {
    const calls = renderAs("ADMIN", {
      "GET /api/v1/admin/users": {
        status: 200,
        body: {
          ...list([user({ username: "zeynep", activated: false }), user({ id: "00000000-0000-7000-8000-000000000003", username: "burak", status: "SUSPENDED" })], 2),
          counts: { all: 7, active: 4, invited: 1, suspended: 2 },
        },
      },
    });
    expect(within(await screen.findByTestId("user-zeynep")).getByText("Davet bekliyor")).toBeTruthy();
    expect(within(screen.getByTestId("user-burak")).getByText("Askıda")).toBeTruthy();
    const filters = screen.getByRole("group", { name: "Duruma göre süz" });
    expect(within(filters).getByRole("button", { name: /Tümü/ }).getAttribute("aria-pressed")).toBe("true");
    expect(within(filters).getByRole("button", { name: /Askıda/ }).textContent).toBe("Askıda2");
    fireEvent.click(within(filters).getByRole("button", { name: /Davet bekliyor/ }));
    await waitFor(() => expect(calls.some((c) => c.url.includes("status=invited"))).toBe(true));
    expect(within(filters).getByRole("button", { name: /Davet bekliyor/ }).getAttribute("aria-pressed")).toBe("true");
  });

  it("changes a role only after confirming", async () => {
    const calls = renderAs("ADMIN", {
      "POST /api/v1/admin/users/00000000-0000-7000-8000-000000000002/role": { status: 200, body: user({ systemRole: "PROJECT_MANAGER" }) },
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    const row = await screen.findByTestId("user-mehmet");
    fireEvent.click(action(row, "Proje yöneticisi"));
    expect(calls.some((c) => c.url.endsWith("/role"))).toBe(false);
    fireEvent.click(action(row, "Proje yöneticisi"));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith("/role"))?.body).toEqual({ systemRole: "PROJECT_MANAGER" }));
    expect(confirm.mock.calls[0]![0]).toContain("Açık oturumları kapanır");
    expect(await screen.findByText("mehmet artık Proje yöneticisi.")).toBeTruthy();
  });

  it("the side panel closes on Escape and on Vazgeç", async () => {
    renderAs("ADMIN");
    await openForm();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await openForm();
    fireEvent.click(screen.getByRole("button", { name: "Vazgeç" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("suspends a user and shows API refusals", async () => {
    const calls = renderAs("ADMIN", {
      "POST /api/v1/admin/users/00000000-0000-7000-8000-000000000002/suspend": { status: 403, body: { message: "insufficient_role" } },
    });
    vi.spyOn(window, "confirm").mockReturnValueOnce(true);
    const other = await screen.findByTestId("user-mehmet");
    fireEvent.click(action(other, "Askıya al"));
    expect((await screen.findByRole("alert")).textContent).toContain("Bu işlem için yetkiniz yok.");
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/suspend"))).toBe(true);
  });

  it("requires a reason for an MFA reset and sends it", async () => {
    const calls = renderAs("ADMIN", {
      "GET /api/v1/admin/users": { status: 200, body: list([user({ mfaEnabled: true })]) },
      "POST /api/v1/admin/users/00000000-0000-7000-8000-000000000002/mfa-reset": { status: 204 },
    });
    const prompt = vi.spyOn(window, "prompt").mockReturnValueOnce("").mockReturnValueOnce("Kimlik görüntülü görüşmeyle doğrulandı, talep #42");
    const row = await screen.findByTestId("user-mehmet");
    fireEvent.click(action(row, "MFA sıfırla"));
    expect(calls.some((c) => c.url.endsWith("/mfa-reset"))).toBe(false);
    fireEvent.click(action(row, "MFA sıfırla"));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith("/mfa-reset"))?.body).toEqual({ reason: "Kimlik görüntülü görüşmeyle doğrulandı, talep #42" }));
    expect(prompt).toHaveBeenCalledTimes(2);
  });

  it("pages through large user lists", async () => {
    const calls = renderAs("ADMIN", { "GET /api/v1/admin/users": { status: 200, body: list([user({})], 120) } });
    await screen.findByText("1 / 3");
    expect(screen.getByText("120 kullanıcı")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Önceki" }).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Sonraki" }));
    await waitFor(() => expect(calls.some((c) => c.url.includes("page=2"))).toBe(true));
  });
  describe("set password and delete (ADR-077)", () => {
    const ID = "00000000-0000-7000-8000-000000000002";

    it("offers both actions in the row menu", async () => {
      renderAs("ADMIN");
      const row = await screen.findByTestId("user-mehmet");
      expect(action(row, "Şifre belirle")).toBeTruthy();
      expect(action(row, "Kullanıcıyı sil")).toBeTruthy();
    });

    it("sets a password and says the sessions were closed", async () => {
      const calls = renderAs("ADMIN", { [`POST /api/v1/admin/users/${ID}/password`]: { status: 200, body: user({}) } });
      fireEvent.click(action(await screen.findByTestId("user-mehmet"), "Şifre belirle"));
      const form = await screen.findByRole("form", { name: "Şifre belirle" });
      fireEvent.change(within(form).getByLabelText("Yeni şifre"), { target: { value: "Uzun-ve-guclu-sifre-42" } });
      fireEvent.change(within(form).getByLabelText("Yeni şifre (tekrar)"), { target: { value: "Uzun-ve-guclu-sifre-42" } });
      fireEvent.submit(form);
      expect(await screen.findByText("mehmet için şifre belirlendi; açık oturumları kapatıldı.")).toBeTruthy();
      expect(calls.find((c) => c.url.endsWith("/password"))?.body).toEqual({ password: "Uzun-ve-guclu-sifre-42" }); // gitleaks:allow (test fixture)
      expect(screen.queryByRole("form", { name: "Şifre belirle" })).toBeNull();
    });

    it("does not send a password that differs from its repeat or breaks the policy", async () => {
      const calls = renderAs("ADMIN");
      fireEvent.click(action(await screen.findByTestId("user-mehmet"), "Şifre belirle"));
      const form = await screen.findByRole("form", { name: "Şifre belirle" });
      const submit = within(form).getByRole<HTMLButtonElement>("button", { name: "Şifreyi belirle" });
      fireEvent.change(within(form).getByLabelText("Yeni şifre"), { target: { value: "Uzun-ve-guclu-sifre-42" } });
      fireEvent.change(within(form).getByLabelText("Yeni şifre (tekrar)"), { target: { value: "Uzun-ve-guclu-sifre-43" } });
      expect(within(form).getByText("Şifreler eşleşmiyor.")).toBeTruthy();
      expect(submit.disabled).toBe(true);
      fireEvent.submit(form);
      fireEvent.change(within(form).getByLabelText("Yeni şifre"), { target: { value: "kisa" } });
      expect(within(form).getByTestId("password-problems").textContent).toMatch(/en az 6/);
      expect(calls.some((c) => c.url.endsWith("/password"))).toBe(false);
    });

    it("deletes only after the user name is typed and reports the outcome", async () => {
      const calls = renderAs("ADMIN", { [`DELETE /api/v1/admin/users/${ID}`]: { status: 200, body: { outcome: "anonymized" } } });
      fireEvent.click(action(await screen.findByTestId("user-mehmet"), "Kullanıcıyı sil"));
      const form = await screen.findByRole("form", { name: "Kullanıcıyı sil" });
      const submit = within(form).getByRole<HTMLButtonElement>("button", { name: "Kullanıcıyı sil" });
      expect(submit.disabled).toBe(true);
      fireEvent.change(within(form).getByLabelText(/kullanıcı adını yazın/), { target: { value: "mehme" } });
      expect(submit.disabled).toBe(true);
      fireEvent.change(within(form).getByLabelText(/kullanıcı adını yazın/), { target: { value: "mehmet" } });
      fireEvent.change(within(form).getByLabelText("Gerekçe (isteğe bağlı)"), { target: { value: "İşten ayrıldı" } });
      expect(submit.disabled).toBe(false);
      fireEvent.submit(form);
      expect(await screen.findByText(/mehmet silindi\. Adı ve e-postası kaldırıldı/)).toBeTruthy();
      const del = calls.find((c) => c.method === "DELETE")!;
      expect(del.url).toBe(`/api/v1/admin/users/${ID}`);
      expect(del.body).toEqual({ confirm: "mehmet", reason: "İşten ayrıldı" });
      expect(del.headers["X-CSRF-Token"]).toBe("csrf-token-from-session");
      // the list is loaded again
      expect(calls.filter((c) => c.method === "GET" && c.url.startsWith("/api/v1/admin/users")).length).toBeGreaterThan(1);
    });

    it("says what to do when the user still owns repositories", async () => {
      renderAs("ADMIN", { [`DELETE /api/v1/admin/users/${ID}`]: { status: 409, body: { message: "user_has_repositories" } } });
      fireEvent.click(action(await screen.findByTestId("user-mehmet"), "Kullanıcıyı sil"));
      const form = await screen.findByRole("form", { name: "Kullanıcıyı sil" });
      fireEvent.change(within(form).getByLabelText(/kullanıcı adını yazın/), { target: { value: "mehmet" } });
      fireEvent.submit(form);
      expect((await within(form).findByRole("alert")).textContent).toContain("kişisel repoları var");
      expect(screen.getByRole("form", { name: "Kullanıcıyı sil" })).toBeTruthy();
    });
  });
});

describe("AdminUsers in English (ADR-084)", () => {
  it("shows the list, filters, row actions and the new user form in English", async () => {
    mockApi({
      "GET /api/v1/auth/session": { status: 200, body: sessionInfo({ role: "ADMIN", id: SELF_ID, mfaEnabled: true }) },
      "GET /api/v1/admin/users": { status: 200, body: list([user({ id: SELF_ID, username: "admin", systemRole: "ADMIN" }), user({ activated: false })]) },
    });
    render(
      <LocaleProvider initial="en">
        <SessionProvider>
          <AdminUsers />
        </SessionProvider>
      </LocaleProvider>,
    );
    const row = await screen.findByTestId("user-mehmet");
    expect(screen.getByRole("heading", { name: "Users" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Filter by status" })).toBeTruthy();
    expect(within(row).getByText("Invited")).toBeTruthy();
    expect(within(row).getByText("User")).toBeTruthy();
    expect(screen.getByText("(you)")).toBeTruthy();
    expect(action(row, "Set password")).toBeTruthy();
    expect(action(row, "Delete user")).toBeTruthy();
    expect(action(row, "System administrator")).toBeTruthy();
    expect(screen.getByText("2 users")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New user" }));
    const form = await screen.findByRole("form", { name: "Create user" });
    expect(within(form).getByLabelText("Username")).toBeTruthy();
    expect(within(form).getByRole("option", { name: "Auditor (company owner)" })).toBeTruthy();
    expect(within(form).getByRole("button", { name: "Cancel" })).toBeTruthy();
  });
});
