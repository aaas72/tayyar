import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { NotificationSettings } from "./notification-settings";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }), usePathname: () => "/settings/notifications" }));
afterEach(cleanup);

function setup(prefs: { emailNotifications: boolean; emailMentions: boolean; emailAvailable: boolean }) {
  const calls = mockApi({
    "GET /api/v1/auth/session": { status: 200, body: sessionInfo() },
    "GET /api/v1/user/preferences": { status: 200, body: prefs },
    "PATCH /api/v1/user/preferences": (call) => ({ status: 200, body: { ...prefs, ...(call.body as object) } }),
  });
  render(
    <SessionProvider>
      <NotificationSettings />
    </SessionProvider>,
  );
  return calls;
}

describe("NotificationSettings", () => {
  it("shows the current choice and saves a change", async () => {
    const calls = setup({ emailNotifications: true, emailMentions: true, emailAvailable: true });
    const box = (await screen.findByLabelText("Bildirimleri e-postayla da gönder")) as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(screen.getByText(/ayse@example.test adresine/)).toBeTruthy();
    fireEvent.click(box);
    await screen.findByText("Kaydedildi.");
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ emailNotifications: false });
    await waitFor(() => expect(box.checked).toBe(false));
    expect(screen.queryByText(/e-posta gönderimi kapalı/)).toBeNull();
    // with e-mail off, the mention switch shows off and cannot be changed
    const mentions = screen.getByLabelText("Benden bahsedildiğinde de e-posta gönder") as HTMLInputElement;
    await waitFor(() => expect(mentions.disabled).toBe(true));
    expect(mentions.checked).toBe(false);
  });

  it("turns mention e-mails off on their own (ADR-070 §7)", async () => {
    const calls = setup({ emailNotifications: true, emailMentions: true, emailAvailable: true });
    const box = (await screen.findByLabelText("Benden bahsedildiğinde de e-posta gönder")) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    await screen.findByText("Kaydedildi.");
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ emailMentions: false });
    await waitFor(() => expect(box.checked).toBe(false));
    expect((screen.getByLabelText("Bildirimleri e-postayla da gönder") as HTMLInputElement).checked).toBe(true);
  });

  it("says when the server has no e-mail", async () => {
    setup({ emailNotifications: true, emailMentions: true, emailAvailable: false });
    expect(await screen.findByText(/e-posta gönderimi kapalı/)).toBeTruthy();
  });
});
