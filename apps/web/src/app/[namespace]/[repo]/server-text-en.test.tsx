import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { LocaleProvider } from "@/i18n";
import { syncCurrentLocale } from "@/i18n/dictionaries";
import { mockApi } from "@/test-utils";
import { PagesPreviewBox } from "./pull/pages-preview";
import { RepoLanguagesSection } from "./repo-insights";

afterEach(() => {
  cleanup();
  syncCurrentLocale("tr");
});

const english = (ui: ReactNode) => render(<LocaleProvider initial="en">{ui}</LocaleProvider>);
const languages = {
  status: 200,
  body: {
    commit: "a".repeat(40),
    languages: [
      { name: "TypeScript", color: "#3178c6", bytes: 900, percent: 90 },
      { name: "Other", color: "#8b949e", bytes: 100, percent: 10, other: true },
    ],
  },
};

describe("codes from the server, worded on the screen (ADR-084)", () => {
  it("the Pages preview explains a failed build in English", async () => {
    const sha = "b".repeat(40);
    mockApi({
      "GET /api/v1/repos/ayse/demo/pulls/7/pages-preview": {
        status: 200,
        body: { preview: { state: "failed", url: "http://x", sha, error: "pages_env_file", errorParams: { files: ".env" }, source: "branch" } },
      },
    });
    english(<PagesPreviewBox fullName="ayse/demo" number={7} headSha={sha} />);
    expect(await screen.findByText("A .env file cannot be published: .env")).toBeTruthy();
  });

  it("the language bar names the rest in the viewer's language", async () => {
    mockApi({ "GET /api/v1/repos/ayse/demo/languages": languages });
    english(<RepoLanguagesSection fullName="ayse/demo" />);
    expect(await screen.findByText("Other")).toBeTruthy();
    expect(screen.getByText("TypeScript")).toBeTruthy();
    cleanup();
    syncCurrentLocale("tr");
    mockApi({ "GET /api/v1/repos/ayse/demo/languages": languages });
    render(<RepoLanguagesSection fullName="ayse/demo" />);
    expect(await screen.findByText("Diğer")).toBeTruthy();
  });
});
