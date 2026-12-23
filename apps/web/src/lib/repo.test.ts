import { describe, expect, it } from "vitest";
import { blameHref, blobHref, decodeSegments, rawHref, resolveRepoPath, treeHref } from "./repo";

describe("repository URLs", () => {
  it("encodes every segment and keeps / as separator", () => {
    expect(treeHref("ayse/demo", "feature/x")).toBe("/ayse/demo/tree/feature/x");
    expect(treeHref("ayse/demo", "main", "a/b")).toBe("/ayse/demo/tree/main/a/b");
    expect(blobHref("ayse/demo", "main", "ü ş.txt")).toBe("/ayse/demo/blob/main/%C3%BC%20%C5%9F.txt");
    expect(blobHref("ayse/demo", "main", "#x?y%41")).toBe("/ayse/demo/blob/main/%23x%3Fy%2541");
    expect(blameHref("ayse/demo", "feature/x", "a b/#c.ts")).toBe("/ayse/demo/blame/feature/x/a%20b/%23c.ts");
    expect(rawHref("ayse/demo", "v1.0", "docs/logo.png")).toBe("/raw/ayse/demo/v1.0/docs/logo.png");
  });

  it("decodes segments exactly once (Next.js hands them over encoded)", () => {
    expect(decodeSegments(["feature", "x", "%C3%BC%20%C5%9F.txt"])).toEqual(["feature", "x", "ü ş.txt"]);
    expect(decodeSegments(["%2541"])).toEqual(["%41"]);
    expect(decodeSegments(["%E0%A4%A"])).toBeNull();
    expect(decodeSegments(undefined)).toEqual([]);
  });

  it("resolves README links inside the repository only", () => {
    expect(resolveRepoPath("docs", "logo.png")).toBe("docs/logo.png");
    expect(resolveRepoPath("docs", "./img/a.png")).toBe("docs/img/a.png");
    expect(resolveRepoPath("docs", "../README.md")).toBe("README.md");
    expect(resolveRepoPath("", "../../../../etc/passwd")).toBe("etc/passwd");
    expect(resolveRepoPath("docs", "/src/index.ts")).toBe("src/index.ts");
    expect(resolveRepoPath("", "a%20b.md#part")).toBe("a b.md");
    for (const external of ["https://example.com/x.png", "mailto:a@b", "#anchor", "//evil.example/x", "javascript:alert(1)"]) {
      expect(resolveRepoPath("", external)).toBeNull();
    }
  });
});
