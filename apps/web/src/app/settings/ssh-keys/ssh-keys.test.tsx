import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { SshKeysSettings } from "./ssh-keys-settings";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }), usePathname: () => "/settings/ssh-keys" }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const K = "/api/v1/user/ssh-keys";
const now = new Date().toISOString();
const key = { id: "00000000-0000-7000-8000-0000000000k1", title: "<b>Laptop</b>", keyType: "ssh-ed25519", bits: null, fingerprint: "SHA256:abc", lastUsedAt: null, createdAt: now };

describe("SshKeysSettings", () => {
  it("lists, adds and deletes keys", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const calls = mockApi({
      "GET /api/v1/auth/session": { status: 200, body: sessionInfo({ mfaEnabled: true }) },
      [`GET ${K}`]: { status: 200, body: [key] },
      [`POST ${K}`]: { status: 201, body: { ...key, id: "00000000-0000-7000-8000-0000000000k2", title: "Desk", fingerprint: "SHA256:def" } },
      [`DELETE ${K}/${key.id}`]: { status: 204 },
    });
    render(
      <SessionProvider>
        <SshKeysSettings />
      </SessionProvider>,
    );
    expect(await screen.findByText("<b>Laptop</b>")).toBeTruthy();
    expect(document.querySelector("li b")).toBeNull();

    const form = screen.getByRole("form", { name: "SSH anahtarı ekle" });
    fireEvent.change(within(form).getByLabelText("Başlık"), { target: { value: " Desk " } });
    fireEvent.change(within(form).getByLabelText("Açık anahtar"), { target: { value: "ssh-ed25519 AAAA me@desk\n" } });
    fireEvent.submit(form);
    expect(await screen.findByText('"Desk" eklendi (SHA256:def).')).toBeTruthy();
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ title: "Desk", key: "ssh-ed25519 AAAA me@desk" });

    fireEvent.click(screen.getByRole("button", { name: "Sil" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.url === `${K}/${key.id}`)).toBe(true));
  });

  it("explains a rejected key", async () => {
    mockApi({
      "GET /api/v1/auth/session": { status: 200, body: sessionInfo({ mfaEnabled: true }) },
      [`GET ${K}`]: { status: 200, body: [] },
      [`POST ${K}`]: { status: 400, body: { message: "ssh_key_unsupported_type" } },
    });
    render(
      <SessionProvider>
        <SshKeysSettings />
      </SessionProvider>,
    );
    expect(await screen.findByText("Henüz SSH anahtarı eklemediniz.")).toBeTruthy();
    const form = screen.getByRole("form", { name: "SSH anahtarı ekle" });
    fireEvent.change(within(form).getByLabelText("Başlık"), { target: { value: "x" } });
    fireEvent.change(within(form).getByLabelText("Açık anahtar"), { target: { value: "ssh-dss AAAA" } });
    fireEvent.submit(form);
    expect((await screen.findByRole("alert")).textContent).toContain("Bu anahtar türü desteklenmiyor");
  });
});
