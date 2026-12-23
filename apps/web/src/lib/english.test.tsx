import { cleanup, render, screen } from "@testing-library/react";
import type { MaintenanceRun, PullEvent } from "@tayyar/shared";
import { afterEach, describe, expect, it } from "vitest";
import { LocaleProvider } from "@/i18n";
import { syncCurrentLocale } from "@/i18n/dictionaries";
import { ApiError, messageFor } from "./api";
import { CI_STATE, CiStateIcon, duration } from "./ci";
import { commitError, NOT_EDITABLE } from "./edit";
import { issueMessage } from "./issue";
import { KIND_LABEL, RECONCILE_FINDINGS, runStatus, runSummaryLine } from "./maintenance";
import { NOTIFICATION_TEXT, eventText, pullMessage } from "./pull";
import { roleLabel } from "./roles";
import { resultCount, searchErrorMessage } from "./search";
import { lineRangeText } from "./suggestion";

afterEach(() => {
  cleanup();
  syncCurrentLocale("tr");
});

/** The provider sets the language that helpers without React context read (ADR-084 §6). */
const english = () => render(<LocaleProvider initial="en">{null}</LocaleProvider>);

describe("lib helpers in English", () => {
  it("messageFor maps API codes, rate limits and network errors", () => {
    english();
    expect(messageFor(new ApiError(401, "invalid_credentials"))).toBe("Incorrect username / email or password.");
    expect(messageFor(new ApiError(429, "x", [], 90))).toBe("Too many attempts. Try again in 90 seconds.");
    expect(messageFor(new ApiError(429, "x"))).toBe("Too many attempts. Wait a moment and try again.");
    expect(messageFor(new ApiError(500, "some_internal_detail"))).toBe("An unexpected error occurred.");
    expect(messageFor(new ApiError(500, "constructor"))).toBe("An unexpected error occurred.");
    expect(messageFor(new TypeError("Failed to fetch"))).toBe("Cannot reach the server. Check your connection.");
  });

  it("screen-specific codes win over the general ones", () => {
    english();
    expect(pullMessage(new ApiError(404, "target_not_found"))).toBe("Target branch not found.");
    expect(pullMessage(new ApiError(404, "not_found"))).toBe("Not found, or you do not have access.");
    expect(issueMessage(new ApiError(400, "assignee_not_allowed", [], undefined, { usernames: ["ali"] }))).toMatch(/^This user cannot be assigned.*\(ali\)$/);
    expect(commitError(new ApiError(409, "path_exists", [], undefined, { path: "a.txt" })).message).toBe("A file already exists at this path: a.txt.");
    expect(searchErrorMessage("query_empty")).toBe("Type a word to search for.");
    expect(searchErrorMessage("whatever")).toBe("The search failed. Try again shortly.");
  });

  it("labels and timeline lines follow the language at the time they are read", () => {
    expect(NOTIFICATION_TEXT["pull_request.approved"]).toBe("onayladı");
    english();
    expect(NOTIFICATION_TEXT["pull_request.approved"]).toBe("approved");
    expect(NOT_EDITABLE.binary).toBe("Binary files cannot be edited in the browser.");
    expect(KIND_LABEL.backup).toBe("Backup");
    expect(RECONCILE_FINDINGS.map(([, label]) => label)[0]).toBe("Repository missing on disk");
    expect(CI_STATE.failure.text).toBe("Failed");
    expect(roleLabel("MAINTAINER")).toBe("Maintainer");
    const event = { type: "merged", metadata: { method: "squash", commit: "0123456789abcdef" } } as unknown as PullEvent;
    expect(eventText(event)).toBe("merged this with a squash (0123456)");
  });

  it("durations, counts and line ranges", () => {
    english();
    expect(duration("2026-01-01T00:00:00Z", "2026-01-01T00:02:05Z")).toBe("2m 5s");
    expect(resultCount({ total: 1, capped: false })).toBe("1 result");
    expect(resultCount({ total: 1000, capped: true })).toBe("1000+ results");
    expect(lineRangeText(2, 4)).toBe("lines 2–4");
    expect(lineRangeText(null, 4)).toBe("line 4");
  });

  it("maintenance run status and summary", () => {
    english();
    const run = { kind: "reconcile", status: "SUCCEEDED", summary: { repositories: 4, missingOnDisk: { count: 2 } } } as unknown as MaintenanceRun;
    expect(runStatus(run)).toEqual({ text: "2 differences", tone: "attention" });
    expect(runSummaryLine(run)).toBe("repository missing on disk: 2");
    const audit = { kind: "audit_verify", status: "SUCCEEDED", summary: { checked: 12345 } } as unknown as MaintenanceRun;
    expect(runSummaryLine(audit)).toBe("12,345 records checked");
  });

  it("CI state icons name the state in English", () => {
    render(
      <LocaleProvider initial="en">
        <CiStateIcon state="cancelled" />
      </LocaleProvider>,
    );
    expect(screen.getByText("Cancelled")).toBeTruthy();
  });
});
