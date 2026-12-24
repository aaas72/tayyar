import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi } from "@/test-utils";
import { ConnectComputer } from "./connect-computer";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const COMMAND = "curl -fsSL https://git.example.test/api/v1/connect/AbCdEfGhIjKlMnOpQrStUvWx | sh";
const LINK = { command: COMMAND, url: "https://git.example.test/api/v1/connect/AbCdEfGhIjKlMnOpQrStUvWx", expiresAt: new Date(Date.now() + 600_000).toISOString() };

/** "Connect your computer" (ADR-080). */
describe("ConnectComputer", () => {
  it("issues a one-time command and shows it with the steps, the limits and a copy button", async () => {
    const calls = mockApi({ "POST /api/v1/user/device-links": { status: 201, body: LINK } });
    render(<ConnectComputer />);
    fireEvent.click(screen.getByRole("button", { name: "Bilgisayarını bağla" }));
    const box = await screen.findByLabelText<HTMLInputElement>("Bağlama komutu");
    expect(box.value).toBe(COMMAND);
    expect(box.readOnly).toBe(true);
    expect(calls.filter((c) => c.method === "POST" && c.url === "/api/v1/user/device-links")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Komutu kopyala" })).toBeTruthy();
    expect(screen.getByText(/tek kullanımlıktır ve 10 dakika geçerlidir/)).toBeTruthy();
    expect(screen.getByText(/Git Bash/)).toBeTruthy();
    // a new command replaces the old one
    fireEvent.click(screen.getByRole("button", { name: "Yeni komut oluştur" }));
    await screen.findByLabelText("Bağlama komutu");
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(2);
  });

  it("shows the API's error", async () => {
    mockApi({ "POST /api/v1/user/device-links": { status: 429, body: { message: "too_many_requests" } } });
    render(<ConnectComputer />);
    fireEvent.click(screen.getByRole("button", { name: "Bilgisayarını bağla" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByLabelText("Bağlama komutu")).toBeNull();
  });
});
