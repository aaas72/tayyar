import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { MfaSetupFlow } from "./mfa-setup-flow";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/mfa-setup" }));

beforeEach(() => router.replace.mockReset());
afterEach(cleanup);

const CODES = Array.from({ length: 10 }, (_, i) => `AAAA-BBBB-CCCC-${String(i).padStart(4, "0")}`);
const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";

function setup(confirm: { status: number; body?: unknown } = { status: 200, body: { recoveryCodes: CODES } }) {
  let state = "MFA_ENROLLMENT";
  const calls = mockApi({
    "GET /api/v1/auth/session": () => ({ status: 200, body: sessionInfo({ state, role: "ADMIN", mfaEnabled: state === "ACTIVE" }) }),
    "POST /api/v1/auth/mfa/totp/setup": { status: 200, body: { secret: SECRET, otpauthUri: `otpauth://totp/Tayyar:admin?secret=${SECRET}&issuer=Tayyar` } },
    "POST /api/v1/auth/mfa/totp/confirm": () => {
      if (confirm.status === 200) state = "ACTIVE";
      return confirm;
    },
  });
  render(
    <SessionProvider>
      <MfaSetupFlow />
    </SessionProvider>,
  );
  return calls;
}

async function toScanStep() {
  fireEvent.change(await screen.findByLabelText("Mevcut parolanız"), { target: { value: "mavi bisiklet sabah yedide" } });
  fireEvent.submit(screen.getByRole("form", { name: "Parola doğrulama" }));
  await screen.findByTestId("totp-secret");
}

describe("MfaSetupFlow", () => {
  it("explains that enrollment is mandatory for the role", async () => {
    setup();
    expect((await screen.findByRole("status")).textContent).toContain("zorunludur");
  });

  it("enrolls: password → secret → code → recovery codes (confirm before leaving)", async () => {
    const calls = setup();
    await toScanStep();
    expect(screen.getByTestId("totp-secret").textContent).toBe("JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP");
    fireEvent.change(screen.getByLabelText("Uygulamadaki 6 haneli kod"), { target: { value: "123456" } });
    fireEvent.submit(screen.getByRole("form", { name: "Kod doğrulama" }));
    const items = await screen.findAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual(CODES);

    const next = screen.getByRole<HTMLButtonElement>("button", { name: "Devam et" });
    expect(next.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("Kodları güvenli bir yere kaydettim."));
    expect(next.disabled).toBe(false);
    fireEvent.click(next);
    expect(router.replace).toHaveBeenCalledWith("/");
    expect(calls.find((c) => c.url.endsWith("/totp/setup"))!.body).toEqual({ password: "mavi bisiklet sabah yedide" });
    expect(calls.find((c) => c.url.endsWith("/totp/confirm"))!.body).toEqual({ code: "123456" });
  });

  it("stays on the code step when the code is wrong", async () => {
    setup({ status: 401, body: { message: "invalid_code" } });
    await toScanStep();
    fireEvent.change(screen.getByLabelText("Uygulamadaki 6 haneli kod"), { target: { value: "000000" } });
    fireEvent.submit(screen.getByRole("form", { name: "Kod doğrulama" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Kod geçersiz");
    expect(screen.queryByTestId("recovery-codes")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("totp-secret")).toBeTruthy());
  });
});
