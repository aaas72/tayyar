// @vitest-environment node
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";
import { buildCsp, generateNonce } from "./lib/csp";
import { config, proxy } from "./proxy";

const directives = (csp: string) => new Map(csp.split("; ").map((d) => [d.split(" ")[0], d.split(" ").slice(1)]));

describe("CSP (P2-16)", () => {
  it("contains the documented baseline (SECURITY_ARCHITECTURE §8)", () => {
    const d = directives(buildCsp("abc", false));
    expect(d.get("default-src")).toEqual(["'self'"]);
    expect(d.get("script-src")).toEqual(["'self'", "'nonce-abc'", "'strict-dynamic'"]);
    expect(d.get("object-src")).toEqual(["'none'"]);
    expect(d.get("frame-ancestors")).toEqual(["'none'"]);
    expect(d.get("base-uri")).toEqual(["'none'"]);
    expect(d.get("worker-src")).toEqual(["'none'"]);
  });

  it("never allows unsafe-inline, and unsafe-eval only in development", () => {
    expect(buildCsp("abc", false)).not.toMatch(/unsafe-inline|unsafe-eval/);
    expect(buildCsp("abc", true)).not.toMatch(/unsafe-inline/);
    expect(directives(buildCsp("abc", true)).get("script-src")).toContain("'unsafe-eval'");
  });

  it("generates 128-bit nonces that do not repeat", () => {
    const nonces = new Set(Array.from({ length: 200 }, generateNonce));
    expect(nonces.size).toBe(200);
    for (const n of nonces) expect(Buffer.from(n, "base64")).toHaveLength(16);
  });

  it("sets a fresh nonce per request on the response and the forwarded request", () => {
    const a = proxy(new NextRequest("http://127.0.0.1:3000/login"));
    const b = proxy(new NextRequest("http://127.0.0.1:3000/login"));
    const csp = a.headers.get("content-security-policy")!;
    const nonce = /'nonce-([^']+)'/.exec(csp)![1];
    // Next.js forwards request header overrides as x-middleware-request-*.
    expect(a.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
    expect(a.headers.get("x-middleware-request-content-security-policy")).toBe(csp);
    expect(b.headers.get("content-security-policy")).not.toBe(csp);
    expect(a.headers.get("x-content-type-options")).toBe("nosniff");
    expect(a.headers.get("x-frame-options")).toBe("DENY");
  });

  it("runs on pages but not on the API, static assets or prefetches", () => {
    const matches = (url: string, headers?: Record<string, string>) =>
      unstable_doesMiddlewareMatch({ config, url, headers });
    expect(matches("/")).toBe(true);
    expect(matches("/login")).toBe(true);
    expect(matches("/forgot-password")).toBe(true);
    expect(matches("/admin/users")).toBe(true);
    expect(matches("/admin/audit")).toBe(true);
    expect(matches("/admin")).toBe(true);
    expect(matches("/admin/maintenance")).toBe(true);
    expect(matches("/api/v1/auth/session")).toBe(false);
    // Raw files keep the API's sandbox CSP; repository pages get the page CSP,
    // also for namespaces that merely start with "api" or "raw".
    expect(matches("/raw/ayse/demo/main/README.md")).toBe(false);
    expect(matches("/ayse/demo/blob/main/README.md")).toBe(true);
    expect(matches("/apiuser/demo")).toBe(true);
    expect(matches("/rawdata/demo")).toBe(true);
    // Git clients stream to the API untouched; a file named x.git in a tree is a page.
    expect(matches("/ayse/demo.git/info/refs")).toBe(false);
    expect(matches("/ayse/demo.git/git-receive-pack")).toBe(false);
    expect(matches("/ayse/demo/tree/main/x.git/y")).toBe(true);
    expect(matches("/_next/static/chunks/app.js")).toBe(false);
    expect(matches("/login", { "next-router-prefetch": "1" })).toBe(false);
  });
});
