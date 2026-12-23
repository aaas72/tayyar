import { describe, expect, it } from "vitest";
import { caseSensitive, findFiles, qualifierValue, resultCount, searchApi, searchErrorMessage, searchHref, segments, withQualifier } from "./search";

describe("search addresses (ADR-068)", () => {
  it("builds the page and API addresses, inside a repository too", () => {
    expect(searchHref("use auth")).toBe("/search?q=use+auth");
    expect(searchHref("x", { repo: "ayse/demo", page: 2 })).toBe("/search?q=x&repo=ayse%2Fdemo&p=2");
    expect(searchApi("a&b")).toBe("/api/v1/search/code?q=a%26b&page=1");
    expect(searchApi("x", { repo: "ayse/demo", page: 3 })).toBe("/api/v1/repos/ayse/demo/search/code?q=x&page=3");
  });

  it("sets, replaces and removes qualifiers", () => {
    expect(withQualifier("useAuth", "repo", "ayse/demo")).toBe("useAuth repo:ayse/demo");
    expect(withQualifier("useAuth repo:x/y ext:ts", "repo", "ayse/demo")).toBe("useAuth ext:ts repo:ayse/demo");
    expect(withQualifier("useAuth lang:go", "lang", null)).toBe("useAuth");
    expect(withQualifier("a", "path", "my docs/")).toBe('a path:"my docs/"');
    expect(qualifierValue('a path:"my docs/" b', "path")).toBe("my docs/");
    expect(qualifierValue("a REPO:Ayse/Demo", "repo")).toBe("Ayse/Demo");
    expect(caseSensitive("x case:yes")).toBe(true);
    expect(caseSensitive("x")).toBe(false);
  });

  it("splits a line at its highlight ranges", () => {
    expect(segments({ text: "export function useAuth() {", ranges: [[16, 23]] })).toEqual([
      { text: "export function ", mark: false },
      { text: "useAuth", mark: true },
      { text: "() {", mark: false },
    ]);
    expect(segments({ text: "aa", ranges: [[0, 1], [1, 2]] }).map((s) => s.mark)).toEqual([true, true]);
    expect(segments({ text: "x", ranges: [] })).toEqual([{ text: "x", mark: false }]);
  });

  it("counts and explains", () => {
    expect(resultCount({ total: 1000, capped: true })).toBe("1000+ sonuç");
    expect(resultCount({ total: 3, capped: false })).toBe("3 sonuç");
    expect(searchErrorMessage("term_too_short")).toMatch(/en az 3 karakter/);
    expect(searchErrorMessage("whatever")).toMatch(/Arama yapılamadı/);
  });
});

describe("findFiles (go to file)", () => {
  const paths = ["src/hooks/useAuth.ts", "src/app/auth/page.tsx", "README.md", "docs/authentication.md", "src/utils/a.ts"];
  it("keeps paths holding the letters in order, file names first, shorter first", () => {
    expect(findFiles(paths, "auth")).toEqual(["src/hooks/useAuth.ts", "docs/authentication.md", "src/app/auth/page.tsx"]);
    expect(findFiles(paths, "sua")).toEqual(["src/utils/a.ts", "src/hooks/useAuth.ts", "src/app/auth/page.tsx", "docs/authentication.md"]);
    expect(findFiles(paths, "zzz")).toEqual([]);
    expect(findFiles(paths, "", 2)).toEqual(paths.slice(0, 2));
  });
});
