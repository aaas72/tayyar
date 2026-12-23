import { readdirSync } from "node:fs";
import { join } from "node:path";
import { RESERVED_NAMES } from "@tayyar/shared";
import { describe, expect, it } from "vitest";

/**
 * Every top-level page shadows a user or project of the same name
 * (`/<namespace>`), so each one must be a reserved name: otherwise someone
 * could register "search" and never reach their own profile or repositories.
 */
describe("top-level routes", () => {
  it("are all reserved namespace names", () => {
    const routes = readdirSync(join(process.cwd(), "src/app"), { withFileTypes: true })
      .filter((e) => e.isDirectory() && !/^[[(_@]/.test(e.name))
      .map((e) => e.name);
    expect(routes.length).toBeGreaterThan(5);
    expect(routes.filter((r) => !RESERVED_NAMES.has(r))).toEqual([]);
  });
});
