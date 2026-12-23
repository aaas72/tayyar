import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * WCAG 2.2 AA contrast of the design tokens (ADR-041 §7), in both themes:
 * normal text needs 4.5:1, large text and UI parts (borders of inputs,
 * focus rings) 3:1.
 */
const css = readFileSync(join(import.meta.dirname, "globals.css"), "utf8");

function tokens(block: string): Record<string, string> {
  return Object.fromEntries([...block.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6});/g)].map((m) => [m[1]!, m[2]!]));
}

const DARK = ':root[data-theme="dark"] {';
const light = tokens(css.slice(css.indexOf(":root {"), css.indexOf(DARK)));
const chosenDark = tokens(css.slice(css.indexOf(DARK), css.indexOf("@media")));
const systemDark = tokens(css.slice(css.indexOf("@media"), css.indexOf("@theme")));
const dark = { ...light, ...chosenDark };

/** ADR-046 §4: the dark theme is written twice (chosen, and the system preference); both must match. */
describe("dark theme blocks", () => {
  it("the chosen and the system dark theme define the same values", () => {
    expect(Object.keys(chosenDark).length).toBeGreaterThan(20);
    expect(systemDark).toEqual(chosenDark);
  });

  it("each block sets its colour scheme for form controls and scrollbars", () => {
    const block = (from: string, to: string) => css.slice(css.indexOf(from), css.indexOf(to));
    expect(block(":root {", DARK)).toContain("color-scheme: light;");
    expect(block(DARK, "@media")).toContain("color-scheme: dark;");
    expect(block("@media", "@theme")).toContain("color-scheme: dark;");
  });
});

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** [foreground, background, minimum] */
const PAIRS: [string, string, number][] = [
  ["fg", "canvas", 4.5],
  ["fg", "subtle", 4.5],
  ["muted", "canvas", 4.5],
  ["muted", "subtle", 4.5],
  ["accent", "canvas", 4.5],
  ["accent", "subtle", 4.5],
  ["on-emphasis", "accent-emphasis", 4.5],
  ["on-emphasis", "success-emphasis", 4.5],
  ["on-emphasis", "success-emphasis-hover", 4.5],
  ["on-emphasis", "danger-emphasis", 4.5],
  ["on-emphasis", "done-emphasis", 4.5],
  ["on-emphasis", "neutral-emphasis", 4.5],
  ["success", "canvas", 4.5],
  ["success", "success-subtle", 4.5],
  ["danger", "canvas", 4.5],
  ["danger", "danger-subtle", 4.5],
  ["attention", "canvas", 4.5],
  ["attention", "attention-subtle", 4.5],
  ["done", "canvas", 4.5],
  ["done", "done-subtle", 4.5],
  ["accent", "accent-subtle", 4.5],
  ["fg", "inset", 4.5],
  // ADR-063: the selected menu entry.
  ["fg", "selected", 4.5],
  ["accent", "canvas", 3],
  // ADR-045: page background, primary action, brand tint behind text.
  ["fg", "page", 4.5],
  ["muted", "page", 4.5],
  ["accent", "page", 4.5],
  ["muted", "inset", 4.5],
  ["on-primary", "primary", 4.5],
  ["on-primary", "primary-hover", 4.5],
  ["fg", "brand-subtle", 4.5],
  ["accent", "accent-subtle", 4.5],
  ["success", "page", 4.5],
  ["danger", "page", 4.5],
  ["attention", "page", 4.5],
];

describe.each([
  ["light", light],
  ["dark", dark],
])("design tokens (%s theme)", (_name, theme) => {
  it("defines every token the dark theme overrides", () => {
    for (const key of Object.keys(dark)) expect(theme[key], key).toMatch(/^#[0-9a-f]{6}$/);
  });

  it.each(PAIRS)("%s on %s reaches %s:1", (fg, bg, min) => {
    expect(contrast(theme[fg]!, theme[bg]!)).toBeGreaterThanOrEqual(min);
  });
});
