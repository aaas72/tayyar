import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Diff } from "@tayyar/shared";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { LocaleProvider } from "@/i18n";
import { syncCurrentLocale } from "@/i18n/dictionaries";
import { mockApi } from "@/test-utils";
import { ConnectComputer } from "./connect-computer";
import { ContributionCalendar, cellTitle, monthLabels, calendarWeeks } from "./contribution-calendar";
import { DiffView } from "./diff-view";
import { DangerZone, Pagination, RelativeTime, Spinner, StateLabel, relativeTime } from "./ui";

afterEach(() => {
  cleanup();
  syncCurrentLocale("tr");
});

const inEnglish = (node: ReactNode) => render(<LocaleProvider initial="en">{node}</LocaleProvider>);

/** Shared components in English (ADR-084). */
describe("components in English", () => {
  it("pagination, pull request state, danger zone and spinner", () => {
    inEnglish(
      <>
        <Pagination page={2} pages={3} onPage={() => undefined} />
        <StateLabel state="merged" />
        <DangerZone>
          <span>x</span>
        </DangerZone>
        <Spinner />
      </>,
    );
    expect(screen.getByRole("navigation", { name: "Pages" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Previous" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Next" })).toBeTruthy();
    expect(screen.getByText("Merged")).toBeTruthy();
    expect(screen.getByText("Danger zone")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Loading");
  });

  it("relative times", () => {
    const now = Date.parse("2026-12-06T12:00:00Z");
    expect(relativeTime("2026-12-06T11:59:30Z", now, "en")).toBe("just now");
    expect(relativeTime("2026-12-06T11:55:00Z", now, "en")).toBe("5 minutes ago");
    expect(relativeTime("2026-11-20T12:00:00Z", now, "en")).toBe("2 weeks ago");
    inEnglish(<RelativeTime value="2026-12-05T12:00:00Z" now={now} />);
    expect(screen.getByText("yesterday").tagName).toBe("TIME");
  });

  it("diff summary and file states", () => {
    const diff = {
      fileCount: 1,
      additions: 1,
      deletions: 0,
      truncated: false,
      files: [{ status: "added", oldPath: null, newPath: "a.txt", oldMode: null, newMode: "100644", similarity: null, additions: 1, deletions: 0, binary: true, hunks: [], collapsed: "binary" }],
    } as unknown as Diff;
    const { container } = inEnglish(<DiffView diff={diff} />);
    expect(container.querySelector("p")?.textContent).toBe("1 file changed");
    expect(screen.getByText("added")).toBeTruthy();
    expect(screen.getByText("Binary file; changes are not shown.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Collapse file" })).toBeTruthy();
  });

  it("contribution calendar", () => {
    const weeks = calendarWeeks("2025-12-01", "2026-12-06", []);
    expect(monthLabels(weeks, "en")[0]).toBe("Dec");
    expect(cellTitle({ date: "2026-12-06", count: 3, level: 2 }, "en")).toMatch(/6 December 2026 · 3 contributions$/);
    inEnglish(<ContributionCalendar from="2025-12-01" to="2026-12-06" days={[{ date: "2026-12-06", count: 1 }]} total={1} />);
    expect(screen.getByRole("group", { name: "Contributions in the last year: 1" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/· 1 contribution$/);
  });

  it("connect your computer", async () => {
    mockApi({ "POST /api/v1/user/device-links": { status: 201, body: { command: "curl x | sh", url: "x", expiresAt: new Date().toISOString() } } });
    inEnglish(<ConnectComputer />);
    fireEvent.click(screen.getByRole("button", { name: "Connect your computer" }));
    expect(await screen.findByLabelText("Connect command")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy command" })).toBeTruthy();
    expect(screen.getByText(/works once and is valid for 10 minutes/)).toBeTruthy();
  });
});
