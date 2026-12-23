import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi } from "@/test-utils";
import { CodeOwnersCheck } from "./code-owners-check";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const R = "/api/v1/repos/ayse/demo";
const XSS = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
const check = (body: object) => ({ [`GET ${R}/code-owners`]: { status: 200, body } });

describe("CodeOwnersCheck (P21-07)", () => {
  it("lists the problems of the file in use with line numbers, values as text (XSS)", async () => {
    const calls = mockApi(
      check({
        ref: "main",
        path: ".tayyar/CODEOWNERS",
        problems: [
          { line: 3, kind: "invalid_pattern", value: `!${XSS}` },
          { line: 4, kind: "unsupported_owner", value: "ali@example.test" },
          { line: 4, kind: "unknown_owner", value: "@veli" },
          { line: 9, kind: "invalid_owner", value: "@a" },
        ],
      }),
    );
    render(<CodeOwnersCheck fullName="ayse/demo" refName="main" path=".tayyar/CODEOWNERS" />);
    const box = await screen.findByTestId("code-owners-problems");
    expect(calls[0]!.url).toBe(`${R}/code-owners?ref=main`);
    const items = [...box.querySelectorAll("li")].map((li) => li.textContent);
    expect(items[0]).toBe(`Satır 3: Desteklenmeyen desen !${XSS}: satır atlanıyor.`);
    expect(items[1]).toContain("Satır 4: Desteklenmeyen sahip ali@example.test");
    expect(items[2]).toContain("Satır 4: @veli bu depoda onay veremiyor");
    expect(items[3]).toContain("Satır 9: Geçersiz sahip @a");
    expect(box.textContent).toContain("4 sorun var");
    expect(document.querySelector("script")).toBeNull();
    expect(document.querySelector("img[onerror]")).toBeNull();
  });

  it("a too large file: no line number, no rules applied", async () => {
    mockApi(check({ ref: "main", path: "CODEOWNERS", problems: [{ line: null, kind: "too_large", value: null }] }));
    render(<CodeOwnersCheck fullName="ayse/demo" refName="main" path="CODEOWNERS" />);
    expect((await screen.findByTestId("code-owners-problems")).textContent).toContain("64 KiB veya 2000 satır sınırını aşıyor; hiçbir kural uygulanmıyor.");
  });

  it("another file that comes first is named; a clean file shows nothing", async () => {
    mockApi(check({ ref: "main", path: ".tayyar/CODEOWNERS", problems: [] }));
    render(<CodeOwnersCheck fullName="ayse/demo" refName="main" path="docs/CODEOWNERS" />);
    expect((await screen.findByRole("status")).textContent).toBe("Bu dosya kullanılmıyor: önce gelen .tayyar/CODEOWNERS dosyası geçerli.");
    cleanup();
    const calls = mockApi(check({ ref: "main", path: ".tayyar/CODEOWNERS", problems: [] }));
    render(<CodeOwnersCheck fullName="ayse/demo" refName="main" path=".tayyar/CODEOWNERS" />);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("other files ask nothing", () => {
    const calls = mockApi({});
    render(<CodeOwnersCheck fullName="ayse/demo" refName="main" path="src/CODEOWNERS" />);
    expect(calls).toHaveLength(0);
  });
});
