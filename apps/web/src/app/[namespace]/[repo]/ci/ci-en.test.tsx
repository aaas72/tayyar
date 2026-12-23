import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "@/i18n";
import { syncCurrentLocale } from "@/i18n/dictionaries";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { ChecksBox } from "./checks";
import { CiRunView } from "./ci-run-view";
import { CiRunsView } from "./ci-runs-view";

const nav = vi.hoisted(() => ({ params: { namespace: "ayse", repo: "demo", number: "4" } as Record<string, string> }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/ayse/demo/ci",
  useParams: () => nav.params,
  useSearchParams: () => new URLSearchParams(),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  syncCurrentLocale("tr");
});

const R = "/api/v1/repos/ayse/demo";
const A = "a".repeat(40);
const now = new Date().toISOString();
const session = { status: 200, body: sessionInfo({ mfaEnabled: true }) };
const repo = {
  status: 200,
  body: {
    id: "00000000-0000-7000-8000-00000000000a",
    namespace: "ayse",
    namespaceKind: "USER",
    slug: "demo",
    fullName: "ayse/demo",
    description: "",
    defaultBranch: "main",
    isArchived: false,
    isEmpty: false,
    createdAt: now,
    access: { role: "MAINTAINER", viaSystemRole: false, permissions: ["repository.read", "ci.run"], overridePermissions: [] },
    cloneUrls: { https: "http://127.0.0.1:3000/ayse/demo.git", ssh: null },
  },
};
const english = (ui: ReactNode) =>
  render(
    <LocaleProvider initial="en">
      <SessionProvider>{ui}</SessionProvider>
    </LocaleProvider>,
  );

describe("CI in English (ADR-084)", () => {
  it("runs: the suggested configuration when none exists", async () => {
    mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo,
      [`GET ${R}/ci/runs`]: { status: 200, body: { items: [], page: 1, pageSize: 25, total: 0, hasConfig: false, canRun: true } },
    });
    english(<CiRunsView />);
    const box = await screen.findByRole("region", { name: "CI setup" });
    expect(within(box).getByText("CI is not set up in this repository yet.")).toBeTruthy();
    expect(box.textContent).toContain("Add the file below as .tayyar/ci.yml to the main branch and push it.");
    expect(within(box).getByRole("button", { name: "Copy" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Runs" })).toBeTruthy();
    expect(screen.getByText(/their logs for 30 days/)).toBeTruthy();
  });

  it("one run: jobs, steps and the exit code", async () => {
    const step = (index: number, name: string, state: string, exitCode: number | null) => ({ index, name, script: `npm run ${name}`, state, exitCode, startedAt: now, finishedAt: now });
    const J = "01a23d11-29bf-7198-a68b-000000000002";
    mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo,
      [`GET ${R}/ci/runs/4`]: {
        status: 200,
        body: {
          number: 4,
          sha: A,
          branch: "main",
          title: "Change",
          event: "push",
          pullRequest: null,
          state: "failure",
          triggeredBy: { username: "ayse", displayName: "Ayse" },
          createdAt: now,
          startedAt: now,
          finishedAt: now,
          configError: null,
          rerunOf: null,
          canRun: true,
          jobs: [
            {
              id: J,
              name: "build",
              image: "node:22",
              state: "failure",
              timeoutMinutes: 20,
              error: null,
              cancelRequested: false,
              logTruncated: false,
              startedAt: now,
              finishedAt: now,
              steps: [step(0, "test", "failure", 3)],
            },
          ],
        },
      },
      [`GET ${R}/ci/jobs/${J}/log`]: { status: 200, body: { chunks: [{ seq: 0, step: null, content: "ready\n" }], done: true, more: false } },
    });
    english(<CiRunView />);
    expect(await screen.findByRole("navigation", { name: "Jobs" })).toBeTruthy();
    const panel = await screen.findByRole("region", { name: "Job: build" });
    expect(within(panel).getByText("exit code 3")).toBeTruthy();
    expect(await within(panel).findByRole("button", { name: /Set up job/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Re-run" })).toBeTruthy();
  });

  it("a configuration error and a Pages error come as codes and are worded in English", async () => {
    nav.params = { namespace: "ayse", repo: "demo", number: "5" };
    const J = "01a23d11-29bf-7198-a68b-000000000003";
    const base = { number: 5, sha: A, branch: "main", title: "Change", event: "push", pullRequest: null, triggeredBy: { username: "ayse", displayName: "Ayse" }, createdAt: now, startedAt: now, finishedAt: now, rerunOf: null, canRun: false };
    mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo,
      [`GET ${R}/ci/runs/5`]: {
        status: 200,
        body: {
          ...base,
          state: "failure",
          configError: "ci_config_image_refused",
          configErrorParams: { job: "build", image: "ubuntu:24.04", allowed: "node:22*" },
          jobs: [
            {
              id: J,
              name: "build",
              image: "node:22",
              state: "success",
              timeoutMinutes: 20,
              error: null,
              cancelRequested: false,
              logTruncated: false,
              startedAt: now,
              finishedAt: now,
              steps: [],
              pages: { state: "failed", error: "pages_symlink", errorParams: { path: "dist/link" } },
            },
          ],
        },
      },
      [`GET ${R}/ci/jobs/${J}/log`]: { status: 200, body: { chunks: [], done: true, more: false } },
    });
    english(<CiRunView />);
    expect(
      await screen.findByText('The image of job "build" (ubuntu:24.04) is not allowed; allowed: node:22*. An administrator can add it to the allow list.'),
    ).toBeTruthy();
    expect(await screen.findByText("A symbolic link cannot be published: dist/link")).toBeTruthy();
    nav.params = { namespace: "ayse", repo: "demo", number: "4" };
  });

  it("checks on a commit", async () => {
    mockApi({
      [`GET ${R}/commits/${A}/statuses`]: {
        status: 200,
        body: { sha: A, state: "success", statuses: [{ context: "ci/build", state: "success", description: "ok", targetUrl: "/ayse/demo/ci/runs/4", createdAt: now }] },
      },
    });
    english(<ChecksBox fullName="ayse/demo" sha={A} />);
    const box = await screen.findByRole("region", { name: "Checks" });
    expect(box.textContent).toContain("All checks have passed");
    expect(within(box).getByRole("link", { name: "Details" }).getAttribute("href")).toBe("/ayse/demo/ci/runs/4");
  });
});
