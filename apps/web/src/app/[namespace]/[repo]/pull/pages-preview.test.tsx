import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi } from "@/test-utils";
import { PagesPreviewBox } from "./pages-preview";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const U = "/api/v1/repos/ayse/demo/pulls/7/pages-preview";
const sha = "c".repeat(40);
const preview = (extra: object = {}) => ({ state: "ready", url: "https://ayse-demo--pr-7.pages.test/", sha, error: null, source: "branch", ...extra });

describe("PagesPreviewBox", () => {
  it("links a ready preview", async () => {
    mockApi({ [`GET ${U}`]: { status: 200, body: { preview: preview() } } });
    render(<PagesPreviewBox fullName="ayse/demo" number={7} headSha={sha} />);
    const link = await screen.findByRole("link", { name: "Önizlemeyi aç ↗" });
    expect(link.getAttribute("href")).toBe("https://ayse-demo--pr-7.pages.test/");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(screen.getByText("Hazır")).toBeTruthy();
  });

  it("shows nothing without a preview", async () => {
    const calls = mockApi({ [`GET ${U}`]: { status: 200, body: { preview: null } } });
    const { container } = render(<PagesPreviewBox fullName="ayse/demo" number={7} headSha={sha} />);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(container.textContent).toBe("");
  });

  it("explains a failed build and a CI site waiting for CI", async () => {
    mockApi({ [`GET ${U}`]: { status: 200, body: { preview: preview({ state: "failed", error: "pages_folder_missing", errorParams: { folder: "docs" } }) } } });
    render(<PagesPreviewBox fullName="ayse/demo" number={7} headSha={sha} />);
    expect(await screen.findByText("Klasör bu commit'te yok: docs")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    cleanup();
    mockApi({ [`GET ${U}`]: { status: 200, body: { preview: preview({ state: null, source: "ci" }) } } });
    render(<PagesPreviewBox fullName="ayse/demo" number={7} headSha={sha} />);
    expect(await screen.findByText(/CI çalışınca önizleme hazırlanır/)).toBeTruthy();
  });
});
