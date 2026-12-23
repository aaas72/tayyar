import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { LoginForm } from "./login-form";
import { MfaVerifyForm } from "./mfa/mfa-verify-form";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/login" }));

beforeEach(() => router.replace.mockReset());
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("LoginForm", () => {
  function setup(loginResponse: { status: number; body?: unknown; headers?: Record<string, string> }, afterLogin = sessionInfo()) {
    let loggedIn = false;
    const calls = mockApi({
      "POST /api/v1/auth/login": () => {
        loggedIn = loginResponse.status === 200;
        return loginResponse;
      },
      "GET /api/v1/auth/session": () => (loggedIn ? { status: 200, body: afterLogin } : { status: 401, body: { message: "authentication_required" } }),
    });
    render(
      <SessionProvider>
        <LoginForm />
      </SessionProvider>,
    );
    return calls;
  }

  it("logs in and goes to a safe ?next= path", async () => {
    window.history.replaceState(null, "", "/login?next=/settings/security");
    const calls = setup({ status: 200, body: { status: "OK" } });
    fill("Kullanıcı adı veya e-posta", "ayse");
    fill("Parola", "mavi bisiklet sabah yedide");
    fireEvent.submit(screen.getByRole("form", { name: "Giriş" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/settings/security"));
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ login: "ayse", password: "mavi bisiklet sabah yedide" });
  });

  it("ignores an off-site ?next= (open redirect)", async () => {
    window.history.replaceState(null, "", "/login?next=//evil.example/");
    setup({ status: 200, body: { status: "OK" } });
    fill("Kullanıcı adı veya e-posta", "ayse");
    fill("Parola", "mavi bisiklet sabah yedide");
    fireEvent.submit(screen.getByRole("form", { name: "Giriş" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/"));
  });

  it("sends MFA users to the second step and ADMINs without MFA to enrollment", async () => {
    setup({ status: 200, body: { status: "MFA_REQUIRED" } }, sessionInfo({ state: "MFA_PENDING" }));
    fill("Kullanıcı adı veya e-posta", "ayse");
    fill("Parola", "x".repeat(12));
    fireEvent.submit(screen.getByRole("form", { name: "Giriş" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/login/mfa"));
    cleanup();

    setup({ status: 200, body: { status: "MFA_ENROLLMENT_REQUIRED" } }, sessionInfo({ state: "MFA_ENROLLMENT", role: "ADMIN" }));
    fill("Kullanıcı adı veya e-posta", "admin");
    fill("Parola", "x".repeat(12));
    fireEvent.submit(screen.getByRole("form", { name: "Giriş" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/mfa-setup"));
  });

  it("shows a generic error on bad credentials and clears the password", async () => {
    setup({ status: 401, body: { message: "invalid_credentials" } });
    fill("Kullanıcı adı veya e-posta", "ayse");
    fill("Parola", "yanlis parola denemesi");
    fireEvent.submit(screen.getByRole("form", { name: "Giriş" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Kullanıcı adı / e-posta veya parola hatalı.");
    expect(screen.getByLabelText<HTMLInputElement>("Parola").value).toBe("");
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("shows the lock-out wait from Retry-After (brute force)", async () => {
    setup({ status: 429, body: { message: "too_many_attempts" }, headers: { "retry-after": "240" } });
    fill("Kullanıcı adı veya e-posta", "ayse");
    fill("Parola", "yanlis parola denemesi");
    fireEvent.submit(screen.getByRole("form", { name: "Giriş" }));
    expect((await screen.findByRole("alert")).textContent).toContain("240 saniye");
  });
});

describe("MfaVerifyForm", () => {
  function setup(verify: { status: number; body?: unknown }) {
    let state = "MFA_PENDING";
    const calls = mockApi({
      "GET /api/v1/auth/session": () => ({ status: 200, body: sessionInfo({ state, mfaEnabled: true }) }),
      "POST /api/v1/auth/mfa/verify": () => {
        if (verify.status === 204) state = "ACTIVE";
        return verify;
      },
    });
    render(
      <SessionProvider>
        <MfaVerifyForm />
      </SessionProvider>,
    );
    return calls;
  }

  it("verifies a TOTP code with the session's CSRF token", async () => {
    const calls = setup({ status: 204 });
    await waitFor(() => expect(calls).toHaveLength(1));
    fill("Doğrulama kodu", "123456");
    fireEvent.submit(screen.getByRole("form", { name: "İki adımlı doğrulama" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/"));
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.body).toEqual({ code: "123456" });
    expect(post.headers["X-CSRF-Token"]).toBe("csrf-token-from-session");
  });

  it("can switch to a recovery code", async () => {
    const calls = setup({ status: 204 });
    await waitFor(() => expect(calls).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: /kurtarma kodu kullan/ }));
    fill("Kurtarma kodu", "ABCD-EFGH-IJKL-MNOP");
    fireEvent.submit(screen.getByRole("form", { name: "İki adımlı doğrulama" }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST")?.body).toEqual({ recoveryCode: "ABCD-EFGH-IJKL-MNOP" }));
  });

  it("shows an error for a wrong or reused code and stays on the page", async () => {
    const calls = setup({ status: 401, body: { message: "invalid_code" } });
    await waitFor(() => expect(calls).toHaveLength(1));
    fill("Doğrulama kodu", "000000");
    fireEvent.submit(screen.getByRole("form", { name: "İki adımlı doğrulama" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Kod geçersiz veya daha önce kullanılmış.");
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("goes back to login when the attempts are exhausted", async () => {
    const calls = setup({ status: 401, body: { message: "mfa_attempts_exceeded" } });
    await waitFor(() => expect(calls).toHaveLength(1));
    fill("Doğrulama kodu", "000000");
    fireEvent.submit(screen.getByRole("form", { name: "İki adımlı doğrulama" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/login"));
  });
});
