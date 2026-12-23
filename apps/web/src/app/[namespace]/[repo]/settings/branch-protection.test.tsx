import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi } from "@/test-utils";
import { BranchProtectionSettings } from "./branch-protection";
import { LocaleProvider } from "@/i18n";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const R = "/api/v1/repos/ayse/demo";
const P = `${R}/branch-protections`;
const repo = (permissions: string[], extra: object = {}) =>
  ({
    id: "00000000-0000-7000-8000-00000000000a",
    namespace: "ayse",
    namespaceKind: "USER",
    slug: "demo",
    fullName: "ayse/demo",
    description: "",
    defaultBranch: "main",
    isArchived: false,
    isEmpty: false,
    createdAt: new Date().toISOString(),
    access: { role: "MAINTAINER", viaSystemRole: false, permissions, overridePermissions: [] },
    cloneUrls: { https: "http://127.0.0.1:3000/ayse/demo.git", ssh: null },
    ...extra,
  }) as never;
const rule = (pattern: string, extra: object = {}) => ({
  id: `00000000-0000-7000-8000-0000000000${pattern.length.toString().padStart(2, "0")}`,
  pattern,
  requirePullRequest: true,
  requiredApprovals: 1,
  dismissStaleApprovals: true,
  blockOnChangesRequested: true,
  requireCodeOwnerReview: false,
  allowForcePush: false,
  allowDeletion: false,
  pushMinRole: "MAINTAINER",
  mergeMinRole: "DEVELOPER",
  requiredStatusChecks: [],
  matchingBranches: 1,
  createdBy: "ayse",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  ...extra,
});
const MANAGE = ["repository.read", "repository.settings", "branch_protection.manage"];

describe("BranchProtectionSettings", () => {
  it("lists rules with what they enforce; user content stays text", async () => {
    mockApi({
      [`GET ${P}`]: {
        status: 200,
        body: {
          rules: [
            rule("main"),
            rule("<img src=x onerror=alert(1)>/*", { requirePullRequest: false, requiredApprovals: 0, allowForcePush: true, allowDeletion: true, pushMinRole: "DEVELOPER", matchingBranches: 3 }),
          ],
        },
      },
    });
    render(<BranchProtectionSettings repo={repo(MANAGE)} />);
    const main = await screen.findByTestId("rule-main");
    expect(main.textContent).toContain("Pull request zorunlu");
    expect(main.textContent).toContain("1 onay");
    expect(main.textContent).toContain("Push eski onayları düşürür");
    expect(main.textContent).toContain("1 dala uyuyor");
    const loose = screen.getByTestId("rule-<img src=x onerror=alert(1)>/*");
    expect(loose.querySelector("img")).toBeNull();
    expect(loose.textContent).toContain("<img src=x onerror=alert(1)>/*");
    expect(loose.textContent).toContain("Force push serbest");
    expect(loose.textContent).toContain("Silinebilir");
    expect(loose.textContent).toContain("3 dala uyuyor");
    expect(loose.textContent).not.toContain("onay");
  });

  it("creates a rule with the ADR-043 defaults and the chosen changes", async () => {
    const calls = mockApi({
      [`GET ${P}`]: { status: 200, body: { rules: [] } },
      [`POST ${P}`]: { status: 201, body: rule("release/*") },
    });
    render(<BranchProtectionSettings repo={repo(MANAGE)} />);
    await screen.findByText(/Kural yok/);
    fireEvent.click(screen.getByRole("button", { name: "Kural ekle" }));
    const form = screen.getByRole("form", { name: "Yeni koruma kuralı" });
    fireEvent.change(within(form).getByLabelText("Dal deseni"), { target: { value: "release/*" } });
    fireEvent.change(within(form).getByLabelText("Gereken onay sayısı"), { target: { value: "2" } });
    fireEvent.click(within(form).getByLabelText("Dal silinebilsin"));
    fireEvent.click(within(form).getByLabelText("Kod sahiplerinin onayı gereksin"));
    fireEvent.change(within(form).getByLabelText("Merge"), { target: { value: "MAINTAINER" } });
    fireEvent.change(within(form).getByLabelText("Geçmesi zorunlu kontroller"), { target: { value: "ci/test, ci/build ci/test" } });
    fireEvent.submit(form);
    await screen.findByText('"release/*" için kural eklendi.');
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      pattern: "release/*",
      requirePullRequest: true,
      requiredApprovals: 2,
      dismissStaleApprovals: true,
      blockOnChangesRequested: true,
      requireCodeOwnerReview: true,
      allowForcePush: false,
      allowDeletion: true,
      pushMinRole: "MAINTAINER",
      mergeMinRole: "MAINTAINER",
      requiredStatusChecks: ["ci/build", "ci/test"],
    });
  });

  it("refuses an invalid check name before sending and lists required checks on the rule", async () => {
    const calls = mockApi({ [`GET ${P}`]: { status: 200, body: { rules: [rule("main", { requiredStatusChecks: ["ci/build", "ci/lint"], requireCodeOwnerReview: true })] } } });
    render(<BranchProtectionSettings repo={repo(MANAGE)} />);
    expect((await screen.findByTestId("rule-main")).textContent).toContain("Zorunlu kontroller: ci/build, ci/lint");
    expect(screen.getByTestId("rule-main").textContent).toContain("Kod sahibi onayı");
    fireEvent.click(screen.getByRole("button", { name: "Kural ekle" }));
    const form = screen.getByRole("form", { name: "Yeni koruma kuralı" });
    fireEvent.change(within(form).getByLabelText("Dal deseni"), { target: { value: "dev" } });
    fireEvent.change(within(form).getByLabelText("Geçmesi zorunlu kontroller"), { target: { value: "ci/" } });
    fireEvent.submit(form);
    expect(await screen.findByText("Geçersiz kontrol adı: ci/. Örnek: ci/build")).toBeTruthy();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("refuses an invalid pattern before sending; shows API errors in Turkish", async () => {
    const calls = mockApi({
      [`GET ${P}`]: { status: 200, body: { rules: [rule("main")] } },
      [`POST ${P}`]: { status: 409, body: { message: "pattern_exists" } },
    });
    render(<BranchProtectionSettings repo={repo(MANAGE)} />);
    await screen.findByTestId("rule-main");
    fireEvent.click(screen.getByRole("button", { name: "Kural ekle" }));
    const form = screen.getByRole("form", { name: "Yeni koruma kuralı" });
    fireEvent.change(within(form).getByLabelText("Dal deseni"), { target: { value: "bad..name" } });
    fireEvent.submit(form);
    expect(await screen.findByText(/Geçersiz desen/)).toBeTruthy();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    fireEvent.change(within(form).getByLabelText("Dal deseni"), { target: { value: "main" } });
    fireEvent.submit(form);
    expect(await screen.findByText("Bu desen için zaten bir kural var.")).toBeTruthy();
  });

  it("edits with PATCH and deletes after confirmation", async () => {
    const calls = mockApi({
      [`GET ${P}`]: { status: 200, body: { rules: [rule("main")] } },
      [`PATCH ${P}/${rule("main").id}`]: { status: 200, body: rule("main", { requiredApprovals: 0 }) },
      [`DELETE ${P}/${rule("main").id}`]: { status: 204 },
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<BranchProtectionSettings repo={repo(MANAGE)} />);
    fireEvent.click(await screen.findByRole("button", { name: "main kuralını düzenle" }));
    const form = screen.getByRole("form", { name: "Kuralı düzenle" });
    expect((within(form).getByLabelText("Dal deseni") as HTMLInputElement).value).toBe("main");
    fireEvent.change(within(form).getByLabelText("Gereken onay sayısı"), { target: { value: "0" } });
    fireEvent.submit(form);
    await screen.findByText('"main" kuralı güncellendi.');
    expect(calls.find((c) => c.method === "PATCH")?.body).toMatchObject({ pattern: "main", requiredApprovals: 0 });
    fireEvent.click(await screen.findByRole("button", { name: "main kuralını sil" }));
    await screen.findByText('"main" kuralı silindi.');
    expect(calls.some((c) => c.method === "DELETE")).toBe(true);
  });

  it("without branch_protection.manage, or on an archived repository, the rules are read-only", async () => {
    mockApi({ [`GET ${P}`]: { status: 200, body: { rules: [rule("main")] } } });
    const { unmount } = render(<BranchProtectionSettings repo={repo(["repository.read", "repository.settings"])} />);
    const row = await screen.findByTestId("rule-main");
    expect(row.querySelector("button")).toBeNull();
    expect(screen.queryByRole("button", { name: "Kural ekle" })).toBeNull();
    unmount();
    render(<BranchProtectionSettings repo={repo(MANAGE, { isArchived: true })} />);
    expect((await screen.findByTestId("rule-main")).querySelector("button")).toBeNull();
  });
});

describe("BranchProtectionSettings in English (ADR-084)", () => {
  it("summarises rules and labels the form in English", async () => {
    mockApi({ [`GET ${P}`]: { status: 200, body: { rules: [rule("main", { requiredApprovals: 2, matchingBranches: 1 })] } } });
    render(
      <LocaleProvider initial="en">
        <BranchProtectionSettings repo={repo(MANAGE)} />
      </LocaleProvider>,
    );
    const main = await screen.findByTestId("rule-main");
    expect(main.textContent).toContain("Pull request required");
    expect(main.textContent).toContain("2 approvals");
    expect(main.textContent).toContain("matches 1 branch");
    expect(screen.getByRole("heading", { name: "Branch protection rules" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit rule main" }));
    const form = await screen.findByRole("form", { name: "Edit rule" });
    expect(within(form).getByLabelText("Branch pattern")).toBeTruthy();
    expect(within(form).getByLabelText("Required approvals")).toBeTruthy();
    expect(within(form).getByRole("button", { name: "Cancel" })).toBeTruthy();
  });
});
