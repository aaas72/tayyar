import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { SecuritySettings } from "./security-settings";
import { LocaleProvider } from "@/i18n";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/settings/security" }));

beforeEach(() => router.replace.mockReset());
afterEach(cleanup);

const now = new Date().toISOString();
function renderWith(info: ReturnType<typeof sessionInfo> | null, routes: Parameters<typeof mockApi>[0] = {}) {
  const calls = mockApi({
    ...(info ? { "GET /api/v1/auth/session": { status: 200, body: info } } : {}),
    "GET /api/v1/auth/sessions": {
      status: 200,
      body: [
        { id: "00000000-0000-7000-8000-0000000000aa", state: "ACTIVE", current: true, ip: "127.0.0.1", userAgent: "Firefox", createdAt: now, lastSeenAt: now },
        { id: "00000000-0000-7000-8000-0000000000bb", state: "ACTIVE", current: false, ip: "10.0.0.9", userAgent: "Chrome", createdAt: now, lastSeenAt: now },
      ],
    },
    "GET /api/v1/auth/tokens": { status: 200, body: [] },
    ...routes,
  });
  render(
    <SessionProvider>
      <SecuritySettings />
    </SessionProvider>,
  );
  return calls;
}

describe("session gate (UX only; the API enforces)", () => {
  it("sends anonymous users to login with a return path", async () => {
    renderWith(null);
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/login?next=%2Fsettings%2Fsecurity"));
    expect(screen.queryByRole("form")).toBeNull();
  });

  it("sends an MFA_PENDING session to the second step", async () => {
    renderWith(sessionInfo({ state: "MFA_PENDING" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/login/mfa"));
    expect(screen.queryByRole("form")).toBeNull();
  });

  it("keeps an MFA_ENROLLMENT session on the enrollment page", async () => {
    renderWith(sessionInfo({ state: "MFA_ENROLLMENT", role: "ADMIN" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/mfa-setup"));
    expect(screen.queryByRole("form")).toBeNull();
  });
});

describe("SecuritySettings", () => {
  it("asks for an MFA code on password change when MFA is on, and refreshes the session", async () => {
    const calls = renderWith(sessionInfo({ mfaEnabled: true }), { "POST /api/v1/auth/password/change": { status: 204 } });
    const form = await screen.findByRole("form", { name: "Parola değiştir" });
    fireEvent.change(within(form).getByLabelText("Mevcut parola"), { target: { value: "mavi bisiklet sabah yedide" } });
    fireEvent.change(within(form).getByLabelText("Yeni parola"), { target: { value: "yesil kalem mavi defter cuma" } });
    fireEvent.change(within(form).getByLabelText("Yeni parola (tekrar)"), { target: { value: "yesil kalem mavi defter cuma" } });
    fireEvent.change(within(form).getByLabelText("Doğrulama kodu"), { target: { value: "123456" } });
    fireEvent.submit(form);
    expect((await within(form).findByRole("status")).textContent).toContain("Diğer tüm oturumlarınız kapatıldı");
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({
      currentPassword: "mavi bisiklet sabah yedide",
      newPassword: "yesil kalem mavi defter cuma",
      code: "123456",
    });
    // Rotated session: the CSRF token is read again.
    expect(calls.filter((c) => c.url === "/api/v1/auth/session")).toHaveLength(2);
  });

  it("does not offer to disable MFA for ADMIN and AUDITOR", async () => {
    for (const role of ["ADMIN", "AUDITOR"]) {
      renderWith(sessionInfo({ role, mfaEnabled: true }));
      await screen.findByRole("form", { name: "Kurtarma kodlarını yenile" });
      expect(screen.queryByRole("form", { name: "İki adımlı doğrulamayı kapat" })).toBeNull();
      expect(screen.getByText(/zorunludur; kapatılamaz/)).toBeTruthy();
      cleanup();
    }
    renderWith(sessionInfo({ role: "USER", mfaEnabled: true }));
    expect(await screen.findByRole("form", { name: "İki adımlı doğrulamayı kapat" })).toBeTruthy();
    cleanup();
    // The API decides (MFA_ENFORCE=false in development, ADR-052): an ADMIN may then turn it off.
    renderWith(sessionInfo({ role: "ADMIN", mfaEnabled: true, mfaRequired: false }));
    expect(await screen.findByRole("form", { name: "İki adımlı doğrulamayı kapat" })).toBeTruthy();
    expect(screen.queryByText(/zorunludur; kapatılamaz/)).toBeNull();
  });

  it("MFA off on the installation (ADR-061): no MFA card, the password change asks for no code", async () => {
    const calls = renderWith(sessionInfo({ role: "ADMIN", mfaRequired: false, mfaAvailable: false }), {
      "POST /api/v1/auth/password/change": { status: 204 },
    });
    const form = await screen.findByRole("form", { name: "Parola değiştir" });
    expect(screen.queryByText("İki adımlı doğrulama")).toBeNull();
    expect(screen.queryByRole("link", { name: /kur/i })).toBeNull();
    expect(within(form).queryByLabelText(/kod/i)).toBeNull();
    expect(calls.some((c) => c.url.includes("/auth/mfa"))).toBe(false);
  });

  it("lists sessions and revokes another one, but not the current one", async () => {
    const calls = renderWith(sessionInfo(), { "DELETE /api/v1/auth/sessions/00000000-0000-7000-8000-0000000000bb": { status: 204 } });
    await screen.findByText("Chrome");
    const buttons = screen.getAllByRole("button", { name: "Kapat" });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]!);
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE")).toBe(true));
  });

  it("shows a new token once and hides it on request", async () => {
    const calls = renderWith(sessionInfo(), {
      "POST /api/v1/auth/tokens": { status: 201, body: { token: "tyrp_secret_value", pat: {} } },
    });
    const form = await screen.findByRole("form", { name: "Token oluştur" });
    fireEvent.change(within(form).getByLabelText("Ad"), { target: { value: "ci" } });
    fireEvent.submit(form);
    expect((await screen.findByTestId("one-time-secret")).textContent).toBe("tyrp_secret_value");
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ name: "ci", scopes: ["api:read"], expiresInDays: 30 });
    fireEvent.click(screen.getByRole("button", { name: "Kopyaladım, gizle" }));
    expect(screen.queryByText("tyrp_secret_value")).toBeNull();
  });

  it("creates a token for Git over HTTPS (repository scopes), and needs at least one scope", async () => {
    const calls = renderWith(sessionInfo(), {
      "POST /api/v1/auth/tokens": { status: 201, body: { token: "tyrp_git", pat: {} } },
    });
    const form = await screen.findByRole("form", { name: "Token oluştur" });
    fireEvent.change(within(form).getByLabelText("Ad"), { target: { value: "laptop" } });
    fireEvent.change(within(form).getByLabelText("API erişimi"), { target: { value: "" } });
    fireEvent.submit(form);
    expect((await screen.findByRole("alert")).textContent).toContain("en az bir erişim");
    expect(calls.some((c) => c.method === "POST")).toBe(false);

    fireEvent.change(within(form).getByLabelText("Git (HTTPS) erişimi"), { target: { value: "repository:write" } });
    fireEvent.submit(form);
    await screen.findByTestId("one-time-secret");
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ name: "laptop", scopes: ["repository:write"], expiresInDays: 30 });
  });
});

describe("SecuritySettings in English (ADR-084)", () => {
  it("shows password, two-step verification, sessions and tokens in English", async () => {
    mockApi({
      "GET /api/v1/auth/session": { status: 200, body: sessionInfo({ mfaEnabled: true }) },
      "GET /api/v1/auth/sessions": {
        status: 200,
        body: [{ id: "00000000-0000-7000-8000-0000000000aa", state: "ACTIVE", current: true, ip: "127.0.0.1", userAgent: null, createdAt: now, lastSeenAt: now }],
      },
      "GET /api/v1/auth/tokens": { status: 200, body: [] },
    });
    render(
      <LocaleProvider initial="en">
        <SessionProvider>
          <SecuritySettings />
        </SessionProvider>
      </LocaleProvider>,
    );
    const form = await screen.findByRole("form", { name: "Change password" });
    expect(within(form).getByLabelText("Current password")).toBeTruthy();
    expect(within(form).getByLabelText("Verification code")).toBeTruthy();
    expect(screen.getByRole("form", { name: "Regenerate recovery codes" })).toBeTruthy();
    expect(await screen.findByText("Unknown client")).toBeTruthy();
    expect(screen.getByText(/this session/)).toBeTruthy();
    const tokens = screen.getByRole("form", { name: "Create token" });
    expect(within(tokens).getByLabelText("API access")).toBeTruthy();
    expect(within(tokens).getByRole("option", { name: "Clone, fetch and push (repository:write)" })).toBeTruthy();
  });
});
