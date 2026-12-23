import { afterEach, describe, expect, it } from "vitest";
import { mockApi } from "@/test-utils";
import { ApiError, api, messageFor, safeNextPath, setCsrfToken } from "./api";

afterEach(() => setCsrfToken(null));

describe("api()", () => {
  it("sends the CSRF header on mutations only, same-origin, never cached", async () => {
    const calls = mockApi({ "GET /api/x": { status: 200, body: { ok: 1 } }, "POST /api/x": { status: 204 } });
    setCsrfToken("t1");
    await api("/api/x");
    await api("/api/x", { method: "POST", body: { a: 1 } });
    expect(calls[0]!.headers["X-CSRF-Token"]).toBeUndefined();
    expect(calls[1]!.headers["X-CSRF-Token"]).toBe("t1");
    expect(calls[1]!.body).toEqual({ a: 1 });
    const init = (globalThis.fetch as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[1]![1];
    expect(init.credentials).toBe("same-origin");
    expect(init.cache).toBe("no-store");
  });

  it("does not invent a CSRF header without a session", async () => {
    const calls = mockApi({ "POST /api/x": { status: 204 } });
    await api("/api/x", { method: "POST" });
    expect(calls[0]!.headers["X-CSRF-Token"]).toBeUndefined();
  });

  it("turns error bodies into ApiError with code, problems and Retry-After", async () => {
    mockApi({
      "POST /api/policy": { status: 400, body: { message: "password_policy", problems: ["too_short"] } },
      "POST /api/locked": { status: 429, body: { message: "too_many_attempts" }, headers: { "retry-after": "120" } },
      "POST /api/zod": { status: 400, body: { message: [{ path: ["x"] }] } },
    });
    await expect(api("/api/policy", { method: "POST" })).rejects.toMatchObject({ status: 400, code: "password_policy", problems: ["too_short"] });
    await expect(api("/api/locked", { method: "POST" })).rejects.toMatchObject({ status: 429, retryAfterSeconds: 120 });
    await expect(api("/api/zod", { method: "POST" })).rejects.toMatchObject({ code: "validation_failed" });
  });
});

describe("messageFor()", () => {
  it("maps known codes to Turkish messages", () => {
    expect(messageFor(new ApiError(401, "invalid_credentials"))).toMatch(/hatalı/);
    expect(messageFor(new ApiError(429, "x", [], 90))).toMatch(/90 saniye/);
    expect(messageFor(new ApiError(400, "password_policy", ["too_short"]))).toMatch(/6/);
  });

  it("falls back to generic text for unknown codes and network errors", () => {
    expect(messageFor(new ApiError(500, "some_internal_detail"))).toBe("Beklenmeyen bir hata oluştu.");
    expect(messageFor(new TypeError("Failed to fetch"))).toMatch(/Sunucuya ulaşılamadı/);
  });
});

describe("safeNextPath()", () => {
  it("refuses paths that become another site once dot segments are removed", () => {
    for (const v of ["/.//evil.example", "/%2e//evil.example", "/a/..//evil.example/x", "/./%2e//evil.example", "/..//evil.example"]) expect(safeNextPath(v)).toBe("/");
    expect(safeNextPath("/a/../repos?tab=1")).toBe("/repos?tab=1");
  });

  it("keeps same-origin paths", () => {
    expect(safeNextPath("/settings/security")).toBe("/settings/security");
    expect(safeNextPath("/admin/users?q=ali")).toBe("/admin/users?q=ali");
  });

  it.each([null, "", "https://evil.example/", "//evil.example/x", "/\\evil.example", "javascript:alert(1)", "evil"])(
    "rejects open-redirect target %s",
    (value) => {
      expect(safeNextPath(value)).toBe("/");
    },
  );
});
