import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { mockApi } from "@/test-utils";
import { LocaleProvider } from "@/i18n";
import { syncCurrentLocale } from "@/i18n/dictionaries";
import { SetupPasswordForm } from "./setup-password-form";

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

// Obviously fake; only its shape (base64url) matters.
const TOKEN = "fake-activation-token-for-tests";
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

function open(hash: string) {
  window.history.replaceState(null, "", `/setup-password${hash}`);
  render(<SetupPasswordForm />);
}

describe("SetupPasswordForm", () => {
  it("reads the token from the fragment and removes it from the URL", async () => {
    mockApi({});
    open(`#token=${TOKEN}`);
    await screen.findByRole("form", { name: "Parola belirleme" });
    expect(window.location.href).not.toContain(TOKEN);
    expect(window.location.hash).toBe("");
  });

  it("submits the token and the new password", async () => {
    const calls = mockApi({ "POST /api/v1/auth/password/reset": { status: 204 } });
    open(`#token=${TOKEN}`);
    await screen.findByRole("form", { name: "Parola belirleme" });
    fill("Yeni parola", "yesil kalem mavi defter cuma");
    fill("Yeni parola (tekrar)", "yesil kalem mavi defter cuma");
    fireEvent.submit(screen.getByRole("form", { name: "Parola belirleme" }));
    expect((await screen.findByRole("status")).textContent).toContain("Parolanız belirlendi");
    expect(calls[0]!.body).toEqual({ token: TOKEN, newPassword: "yesil kalem mavi defter cuma" });
  });

  it("rejects a missing or malformed token without calling the API", async () => {
    const calls = mockApi({});
    open("#token=<script>");
    expect((await screen.findByRole("alert")).textContent).toContain("Bağlantı eksik veya bozuk");
    cleanup();
    open("");
    expect((await screen.findByRole("alert")).textContent).toContain("Bağlantı eksik veya bozuk");
    expect(calls).toHaveLength(0);
  });

  it("does not submit mismatching passwords", async () => {
    const calls = mockApi({});
    open(`#token=${TOKEN}`);
    await screen.findByRole("form", { name: "Parola belirleme" });
    fill("Yeni parola", "yesil kalem mavi defter cuma");
    fill("Yeni parola (tekrar)", "yesil kalem mavi defter cumartesi");
    fireEvent.submit(screen.getByRole("form", { name: "Parola belirleme" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Parolalar eşleşmiyor.");
    expect(calls).toHaveLength(0);
  });

  it("shows policy problems live and keeps submit disabled", async () => {
    mockApi({});
    open(`#token=${TOKEN}`);
    await screen.findByRole("form", { name: "Parola belirleme" });
    fill("Yeni parola", "kisa");
    expect((screen.getByTestId("password-problems")).textContent).toContain("6");
    expect((screen.getByRole("button", { name: "Parolayı belirle" })) as HTMLButtonElement).toHaveProperty("disabled", true);
  });

  it("explains a used or expired link (token reuse)", async () => {
    mockApi({ "POST /api/v1/auth/password/reset": { status: 400, body: { message: "invalid_or_expired_token" } } });
    open(`#token=${TOKEN}`);
    await screen.findByRole("form", { name: "Parola belirleme" });
    fill("Yeni parola", "yesil kalem mavi defter cuma");
    fill("Yeni parola (tekrar)", "yesil kalem mavi defter cuma");
    fireEvent.submit(screen.getByRole("form", { name: "Parola belirleme" }));
    expect((await screen.findByRole("alert")).textContent).toContain("kullanılmış veya süresi dolmuş");
  });

  it("picks up a second link pasted into the same tab", async () => {
    mockApi({});
    open("");
    await screen.findByRole("alert");
    window.history.replaceState(null, "", `/setup-password#token=${TOKEN}`);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await waitFor(() => expect(screen.getByRole("form", { name: "Parola belirleme" })).toBeTruthy());
    expect(window.location.hash).toBe("");
  });
});

describe("SetupPasswordForm in English (ADR-084)", () => {
  afterEach(() => syncCurrentLocale("tr"));

  it("labels the form in English and reports a mismatch", async () => {
    mockApi({});
    window.history.replaceState(null, "", `/setup-password#token=${TOKEN}`);
    render(
      <LocaleProvider initial="en">
        <SetupPasswordForm />
      </LocaleProvider>,
    );
    await screen.findByRole("form", { name: "Set password" });
    fill("New password", "yesil kalem mavi defter cuma");
    fill("New password (again)", "yesil kalem mavi defter pazar");
    fireEvent.submit(screen.getByRole("form", { name: "Set password" }));
    expect(await screen.findByText("The passwords do not match.")).toBeTruthy();
  });

  it("lists the password policy problems in English", async () => {
    mockApi({});
    window.history.replaceState(null, "", `/setup-password#token=${TOKEN}`);
    render(
      <LocaleProvider initial="en">
        <SetupPasswordForm />
      </LocaleProvider>,
    );
    await screen.findByRole("form", { name: "Set password" });
    fill("New password", "kisa");
    expect(screen.getByTestId("password-problems").textContent).toBe("The password must be at least 6 characters.");
  });

  it("explains a broken link in English", async () => {
    window.history.replaceState(null, "", "/setup-password");
    render(
      <LocaleProvider initial="en">
        <SetupPasswordForm />
      </LocaleProvider>,
    );
    expect(await screen.findByText(/The link is incomplete or broken/)).toBeTruthy();
  });
});
