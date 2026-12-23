import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "@/i18n";
import { syncCurrentLocale } from "@/i18n/dictionaries";
import { HealthStatus, READY_URL } from "./health-status";

function mockFetch(impl: () => Promise<Response>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(impl);
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

afterEach(() => {
  cleanup();
});

describe("HealthStatus", () => {
  it("shows a loading state until the API answers", () => {
    mockFetch(() => new Promise<Response>(() => {}));
    render(<HealthStatus />);
    expect(screen.getByTestId("health").textContent).toContain("Sistem denetleniyor");
  });

  it("calls the same-origin ready endpoint and shows ok", async () => {
    const fetchSpy = mockFetch(async () =>
      json({ status: "ok", database: "up", uptime: 42, timestamp: new Date().toISOString() }, 200),
    );
    render(<HealthStatus />);
    expect(await screen.findByText("Sistem çalışıyor")).toBeTruthy();
    cleanup();
    render(<HealthStatus detail />);
    expect(await screen.findByText("Sistem çalışıyor · veritabanı çalışıyor · 1 dakikadır açık")).toBeTruthy();
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(READY_URL);
    expect(READY_URL).toBe("/api/health/ready");
  });

  it("shows the HTTP status when the database is down (503)", async () => {
    mockFetch(async () => json({ status: "error", database: "down", timestamp: new Date().toISOString() }, 503));
    render(<HealthStatus detail />);
    expect(await screen.findByText("Sisteme ulaşılamıyor: HTTP 503 (database: down)")).toBeTruthy();
  });

  it("shows an error when the API is unreachable", async () => {
    mockFetch(() => Promise.reject(new TypeError("fetch failed")));
    render(<HealthStatus />);
    expect(await screen.findByText("Sisteme şu an ulaşılamıyor. Biraz sonra tekrar deneyin.")).toBeTruthy();
  });

  it("does not treat a non-JSON 200 response as healthy", async () => {
    mockFetch(async () => new Response("<html>proxy page</html>", { status: 200 }));
    render(<HealthStatus detail />);
    expect(await screen.findByText("Sisteme ulaşılamıyor: HTTP 200 (database: unknown)")).toBeTruthy();
  });
});

describe("HealthStatus in English (ADR-084)", () => {
  afterEach(() => syncCurrentLocale("tr"));

  it("shows the state and uptime in English", async () => {
    mockFetch(async () => json({ status: "ok", database: "up", uptime: 7200, timestamp: new Date().toISOString() }, 200));
    render(
      <LocaleProvider initial="en">
        <HealthStatus detail />
      </LocaleProvider>,
    );
    expect(await screen.findByText("System is running · database running · up for 2 hours")).toBeTruthy();
  });
});
