import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import { commitError, editHref, lineDiff, newFileHref, toBase64, uploadHref } from "./edit";

describe("edit addresses", () => {
  it("encode each segment of the branch and the path", () => {
    expect(editHref("ayse/demo", "feature/x", "docs/ü ş.md")).toBe("/ayse/demo/edit/feature/x/docs/%C3%BC%20%C5%9F.md");
    expect(newFileHref("ayse/demo", "main")).toBe("/ayse/demo/new/main");
    expect(uploadHref("ayse/demo", "main", "a/#b")).toBe("/ayse/demo/upload/main/a/%23b");
  });
});

describe("lineDiff", () => {
  it("finds the changed lines with three lines of context, line numbers on both sides", () => {
    const before = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"].join("\n") + "\n";
    const after = ["1", "2", "3", "4", "beş", "6", "7", "8", "9", "10", "11"].join("\n") + "\n";
    const diff = lineDiff("a.txt", "a.txt", before, after);
    expect(diff).toMatchObject({ additions: 2, deletions: 1, fileCount: 1 });
    const [file] = diff.files;
    expect(file).toMatchObject({ status: "modified", oldPath: "a.txt", newPath: "a.txt" });
    expect(file!.hunks).toHaveLength(1);
    const lines = file!.hunks[0]!.lines;
    expect(lines.filter((l) => l.kind !== "context").map((l) => [l.kind, l.text, l.oldLine, l.newLine])).toEqual([
      ["delete", "5", 5, null],
      ["add", "beş", null, 5],
      ["add", "11", null, 11],
    ]);
    expect(lines[0]).toMatchObject({ kind: "context", text: "2", oldLine: 2, newLine: 2 });
    expect(file!.hunks[0]!.header).toBe("@@ -2,9 +2,10 @@");
  });

  it("splits far apart changes into hunks; new and deleted files", () => {
    const base = Array.from({ length: 30 }, (_, i) => `satır ${i + 1}`);
    const changed = [...base];
    changed[1] = "değişti";
    changed[27] = "bu da";
    expect(lineDiff("a", "a", base.join("\n"), changed.join("\n")).files[0]!.hunks).toHaveLength(2);
    expect(lineDiff(null, "yeni.md", "", "a\nb\n").files[0]).toMatchObject({ status: "added", additions: 2, deletions: 0 });
    expect(lineDiff("a", "b", "x", "x").files[0]).toMatchObject({ status: "renamed", additions: 0, hunks: [] });
  });
});

describe("commitError", () => {
  it("explains refusals in Turkish, with the paths and findings that came with them", () => {
    expect(commitError(new ApiError(409, "file_changed", [], undefined, { paths: ["README.md"] }))).toMatchObject({ paths: ["README.md"] });
    expect(commitError(new ApiError(403, "branch_protected", [], undefined, { reason: "pull_request_required" })).message).toMatch(/pull request ile gelmeli/);
    const secret = commitError(new ApiError(422, "secret_detected", [], undefined, { findings: [{ path: "a.js", line: 2, label: "AWS erişim anahtarı", preview: "AKIA… (20 karakter)" }], more: 3 }));
    expect(secret.findings).toHaveLength(1);
    expect(secret.more).toBe(3);
    expect(commitError(new ApiError(413, "too_large", [], undefined, { limit: "file", path: "big.zip" })).message).toBe("Dosya çok büyük: big.zip.");
  });
});

describe("toBase64", () => {
  it("encodes any bytes", async () => {
    expect(await toBase64(new Blob([new Uint8Array([0, 255, 137, 80])]))).toBe("AP+JUA==");
  });
});
