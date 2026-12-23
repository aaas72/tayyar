import type { DiffFile } from "@tayyar/shared";
import { describe, expect, it } from "vitest";
import { diffLines, lineRangeText, suggestionBlock, threadLines } from "./suggestion";

const file = {
  hunks: [
    {
      header: "@@ -1,4 +1,4 @@",
      lines: [
        { kind: "context", oldLine: 1, newLine: 1, text: "bir" },
        { kind: "delete", oldLine: 2, newLine: null, text: "iki" },
        { kind: "add", oldLine: null, newLine: 2, text: "İKİ" },
        { kind: "add", oldLine: null, newLine: 3, text: "üç" },
        { kind: "context", oldLine: 3, newLine: 4, text: "dört" },
      ],
    },
  ],
} as unknown as DiffFile;

describe("suggestion helpers", () => {
  it("suggestionBlock: a fence longer than any backtick run", () => {
    expect(suggestionBlock(["a", "b"])).toBe("```suggestion\na\nb\n```");
    expect(suggestionBlock(["x ```` y"])).toBe("`````suggestion\nx ```` y\n`````");
    expect(suggestionBlock([])).toBe("```suggestion\n```");
  });

  it("diffLines: one side of one hunk", () => {
    expect(diffLines(file, "new", 1, 3)).toEqual(["bir", "İKİ", "üç"]);
    expect(diffLines(file, "old", 2, 3)).toEqual(["iki", "dört"]);
    expect(diffLines(file, "new", 3, 9)).toBeNull();
  });

  it("threadLines: the range at the end of the snippet, on the thread's side", () => {
    const diffHunk = " bir\n-iki\n+İKİ\n+üç";
    expect(threadLines({ diffHunk, side: "new", originalLine: 3, originalStartLine: 2 })).toEqual(["İKİ", "üç"]);
    expect(threadLines({ diffHunk, side: "new", originalLine: 3, originalStartLine: null })).toEqual(["üç"]);
    expect(threadLines({ diffHunk: " bir\n-iki", side: "old", originalLine: 2, originalStartLine: 1 })).toEqual(["bir", "iki"]);
  });

  it("lineRangeText", () => {
    expect(lineRangeText(null, 4)).toBe("4. satır");
    expect(lineRangeText(2, 4)).toBe("2–4. satırlar");
  });
});
