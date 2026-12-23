import { describe, expect, it } from "vitest";
import { duration, parseAnsi } from "./ci";

describe("parseAnsi", () => {
  it("turns colour codes into classes and drops other escapes", () => {
    const { segments } = parseAnsi("\x1b[1m\x1b[31mHATA\x1b[0m: \x1b[32mtamam\x1b[39m düz\x1b[2K\x1b]0;başlık\x07");
    expect(segments).toEqual([
      { text: "HATA", className: "text-danger font-semibold" },
      { text: ": ", className: "" },
      { text: "tamam", className: "text-success" },
      { text: " düz", className: "" },
    ]);
  });

  it("carries the state to the next line and ignores 256-colour arguments", () => {
    const first = parseAnsi("\x1b[33muyarı");
    expect(parseAnsi("devam\x1b[m", first.state).segments).toEqual([{ text: "devam", className: "text-attention" }]);
    expect(parseAnsi("\x1b[38;5;196;1mkırmızı").segments).toEqual([{ text: "kırmızı", className: "font-semibold" }]);
  });

  it("never produces markup from the log text", () => {
    expect(parseAnsi("<img src=x onerror=alert(1)>").segments).toEqual([{ text: "<img src=x onerror=alert(1)>", className: "" }]);
  });
});

describe("duration", () => {
  it("formats seconds, minutes and hours; null before the start", () => {
    const t = Date.parse("2026-01-01T00:00:00Z");
    expect(duration(null, null)).toBeNull();
    expect(duration("2026-01-01T00:00:00Z", "2026-01-01T00:00:41Z")).toBe("41 sn");
    expect(duration("2026-01-01T00:00:00Z", "2026-01-01T00:02:05Z")).toBe("2 dk 5 sn");
    expect(duration("2026-01-01T00:00:00Z", null, t + 3_720_000)).toBe("1 sa 2 dk");
  });
});
