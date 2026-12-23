import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi } from "@/test-utils";
import { LoginForm } from "../login/login-form";
import { ForgotPasswordForm } from "./forgot-password-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }), usePathname: () => "/forgot-password" }));
vi.mock("@/lib/session", () => ({ useSession: () => ({ refresh: vi.fn() }) }));

afterEach(cleanup);

const features = (on: boolean) => ({ "GET /api/v1/auth/features": { status: 200, body: { passwordResetByEmail: on } } });

describe("ForgotPasswordForm", () => {
  it("sends the login and shows the same neutral message whatever the account", async () => {
    const calls = mockApi({ ...features(true), "POST /api/v1/auth/password/forgot": { status: 202 } });
    render(<ForgotPasswordForm />);
    const form = await screen.findByRole("form", { name: "Parola sıfırlama" });
    fireEvent.change(screen.getByLabelText("Kullanıcı adı veya e-posta"), { target: { value: "ayse@example.test" } });
    fireEvent.submit(form);
    expect((await screen.findByRole("status")).textContent).toContain("Bu bilgilere ait etkin bir hesap varsa");
    expect(calls.find((c) => c.method === "POST")).toMatchObject({ url: "/api/v1/auth/password/forgot", body: { login: "ayse@example.test" } });
    expect(screen.queryByRole("form")).toBeNull();
  });

  it("says e-mail reset is off when the server has no e-mail", async () => {
    mockApi(features(false));
    render(<ForgotPasswordForm />);
    expect((await screen.findByRole("status")).textContent).toContain("kapalı");
    expect(screen.queryByRole("form")).toBeNull();
  });

  it("a 404 from the endpoint also means off", async () => {
    mockApi({ "POST /api/v1/auth/password/forgot": { status: 404, body: { message: "Not Found" } } });
    render(<ForgotPasswordForm />);
    fireEvent.change(screen.getByLabelText("Kullanıcı adı veya e-posta"), { target: { value: "x" } });
    fireEvent.submit(screen.getByRole("form", { name: "Parola sıfırlama" }));
    expect((await screen.findByRole("status")).textContent).toContain("kapalı");
  });

  it("shows other errors and keeps the form", async () => {
    mockApi({ ...features(true), "POST /api/v1/auth/password/forgot": { status: 429, body: { message: "ThrottlerException: Too Many Requests" } } });
    render(<ForgotPasswordForm />);
    fireEvent.change(await screen.findByLabelText("Kullanıcı adı veya e-posta"), { target: { value: "x" } });
    fireEvent.submit(screen.getByRole("form", { name: "Parola sıfırlama" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("form", { name: "Parola sıfırlama" })).toBeTruthy();
  });
});

describe("LoginForm: forgot password link", () => {
  it("offered only when e-mail reset is on", async () => {
    mockApi(features(true));
    render(<LoginForm />);
    expect((await screen.findByRole("link", { name: "Parolamı unuttum" })).getAttribute("href")).toBe("/forgot-password");
    cleanup();
    mockApi(features(false));
    render(<LoginForm />);
    await waitFor(() => expect(screen.getByText(/parolanızı unuttuysanız sistem yöneticinize/)).toBeTruthy());
    expect(screen.queryByRole("link", { name: "Parolamı unuttum" })).toBeNull();
  });
});
