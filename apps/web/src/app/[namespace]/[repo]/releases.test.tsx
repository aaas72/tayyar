import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { ReleaseForm } from "./releases/release-form";
import { ReleaseDetail, ReleasesView } from "./releases/releases-view";
import { TagsView } from "./tags/tags-view";

const nav = vi.hoisted(() => ({
  router: { replace: vi.fn(), push: vi.fn() },
  params: { namespace: "ayse", repo: "demo" } as Record<string, string | string[]>,
  search: new URLSearchParams(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => nav.router,
  usePathname: () => "/ayse/demo/releases",
  useParams: () => nav.params,
  useSearchParams: () => nav.search,
}));

beforeEach(() => {
  nav.router.push.mockReset();
  nav.params = { namespace: "ayse", repo: "demo" };
  nav.search = new URLSearchParams();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const R = "/api/v1/repos/ayse/demo";
const A = "a".repeat(40);
const B = "b".repeat(40);
const now = new Date().toISOString();
const XSS = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
const wrap = (ui: React.ReactNode) => render(<SessionProvider>{ui}</SessionProvider>);
const session = { status: 200, body: sessionInfo({ mfaEnabled: true }) };
const MANAGER = ["repository.read", "repository.push", "release.manage", "tag.create"];
const READER = ["repository.read"];
const repo = (permissions: string[] = MANAGER, extra: object = {}) => ({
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
    access: { role: "MAINTAINER", viaSystemRole: false, permissions, overridePermissions: [] },
    cloneUrls: { https: "http://127.0.0.1:3000/ayse/demo.git", ssh: null },
    ...extra,
  },
});
const REFS = {
  status: 200,
  body: { defaultBranch: "main", branches: [{ name: "main", oid: A }, { name: "develop", oid: B }], tags: [{ name: "v1.0.0", oid: A }, { name: "nightly", oid: B }] },
};
const commit = (oid: string, subject: string) => ({ oid, subject, authorName: "Ayşe", authoredAt: now });
const release = (tagName: string, extra: object = {}) => ({
  tagName,
  targetOid: A,
  title: `Sürüm ${tagName}`,
  notes: "",
  prerelease: false,
  draft: false,
  latest: false,
  tagExists: true,
  author: { username: "ayse", displayName: "Ayşe Yılmaz" },
  createdAt: now,
  publishedAt: now,
  ...extra,
});
const list = (items: object[], canManage = true) => ({ status: 200, body: { items, page: 1, pageSize: 20, total: items.length, canManage, latest: null } });

describe("TagsView (P8-07)", () => {
  const tags = (canManage: boolean) => ({
    status: 200,
    body: {
      canManage,
      truncated: false,
      tags: [
        { name: "v1.0.0", annotated: true, subject: XSS, tagger: { name: "Ayşe", email: "a@x", date: now }, commit: commit(A, "ilk"), release: { title: "Bir", draft: false } },
        { name: "nightly/2026", annotated: false, subject: "", tagger: null, commit: commit(B, "gece"), release: null },
      ],
    },
  });

  it("lists tags with kind and release; messages are text; the release's tag cannot be deleted", async () => {
    const calls = mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(), [`GET ${R}/refs`]: REFS, [`GET ${R}/tags`]: tags(true), [`DELETE ${R}/tags/nightly/2026`]: { status: 204 } });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    wrap(<TagsView />);
    const row = await screen.findByTestId("tag-v1.0.0");
    expect(row.textContent).toContain("annotated");
    expect(row.textContent).toContain("Sürüm");
    expect(row.textContent).toContain(XSS);
    expect(row.querySelector("img, script")).toBeNull();
    expect(within(row).getByRole("button", { name: "v1.0.0 yayınlanmış bir sürüme ait; silinemez" })).toHaveProperty("disabled", true);
    expect(within(row).getByRole("link", { name: /zip/ }).getAttribute("href")).toBe(`${R}/download?ref=v1.0.0&format=zip`);
    const light = screen.getByTestId("tag-nightly/2026");
    expect(light.textContent).toContain("lightweight");
    expect(within(light).getByRole("link", { name: "Sürüm oluştur" }).getAttribute("href")).toBe("/ayse/demo/releases/new?tag=nightly%2F2026");
    fireEvent.click(within(light).getByRole("button", { name: "nightly/2026 etiketini sil" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.url === `${R}/tags/nightly/2026`)).toBe(true));
  });

  it("creates an annotated tag on the chosen branch; refuses an invalid name locally; shows conflicts", async () => {
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/refs`]: REFS,
      [`GET ${R}/tags`]: tags(true),
      [`POST ${R}/tags`]: (c) => (c.body as { name: string }).name === "v1.0.0" ? { status: 409, body: { message: "tag_exists" } } : { status: 201, body: {} },
    });
    wrap(<TagsView />);
    const form = await screen.findByRole("form", { name: "Etiket oluştur" });
    fireEvent.change(within(form).getByLabelText("Yeni etiket"), { target: { value: "a..b" } });
    fireEvent.submit(form);
    expect((await screen.findByRole("alert")).textContent).toBe("Geçersiz etiket adı.");
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    fireEvent.change(within(form).getByLabelText("Yeni etiket"), { target: { value: "v1.0.0" } });
    fireEvent.submit(form);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Bu adla bir etiket zaten var."));
    fireEvent.change(within(form).getByLabelText("Yeni etiket"), { target: { value: "v1.1.0" } });
    fireEvent.change(within(form).getByLabelText("Hedef"), { target: { value: "develop" } });
    fireEvent.change(within(form).getByLabelText("Mesaj"), { target: { value: "# Notlar" } });
    fireEvent.submit(form);
    await waitFor(() => expect(calls.filter((c) => c.method === "POST").at(-1)?.body).toEqual({ name: "v1.1.0", target: "develop", message: "# Notlar" }));
  });

  it("readers get the list and downloads, no form and no delete", async () => {
    mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(READER), [`GET ${R}/refs`]: REFS, [`GET ${R}/tags`]: tags(false) });
    wrap(<TagsView />);
    await screen.findByTestId("tag-v1.0.0");
    expect(screen.queryByRole("form", { name: "Etiket oluştur" })).toBeNull();
    expect(screen.queryByRole("button", { name: /sil/ })).toBeNull();
    expect(screen.queryByRole("link", { name: "Sürüm oluştur" })).toBeNull();
  });
});

describe("ReleasesView (P8-08)", () => {
  it("shows labels, sanitized notes and downloads; publishes a draft and deletes", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/releases`]: list([
        release("v2.0.0", { draft: true, publishedAt: null, tagExists: false, targetOid: B, title: `Taslak ${XSS}` }),
        release("v1.1.0-rc.1", { prerelease: true }),
        release("v1.0.0", { latest: true, notes: `## Notlar\n\n${XSS}\n\n[tıkla](javascript:alert(1))` }),
      ]),
      [`POST ${R}/releases/v2.0.0/publish`]: { status: 200, body: release("v2.0.0") },
      [`DELETE ${R}/releases/v1.0.0`]: { status: 204 },
    });
    wrap(<ReleasesView />);
    const draft = await screen.findByTestId("release-v2.0.0");
    expect(draft.textContent).toContain("Taslak");
    expect(draft.textContent).toContain("Etiket yayında oluşturulacak");
    expect(draft.textContent).toContain(XSS);
    expect(within(draft).getByRole("link", { name: "Kaynak kod (zip)" }).getAttribute("href")).toBe(`${R}/download?ref=${B}&format=zip`);
    expect(screen.getByTestId("release-v1.1.0-rc.1").textContent).toContain("Ön sürüm");
    const stable = screen.getByTestId("release-v1.0.0");
    expect(stable.textContent).toContain("Son sürüm");
    expect(within(stable).getByRole("heading", { name: "Notlar" })).toBeTruthy();
    expect(stable.querySelector("img, script")).toBeNull();
    expect(within(stable).queryByRole("link", { name: "tıkla" })?.getAttribute("href") ?? null).toBeNull();
    expect(within(stable).getByRole("link", { name: "Kaynak kod (tar.gz)" }).getAttribute("href")).toBe(`${R}/download?ref=v1.0.0&format=tar.gz`);

    fireEvent.click(within(draft).getByRole("button", { name: "Yayınla" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url === `${R}/releases/v2.0.0/publish`)).toBe(true));
    expect((await screen.findByRole("status")).textContent).toBe("v2.0.0 yayınlandı.");
    fireEvent.click(within(screen.getByTestId("release-v1.0.0")).getByRole("button", { name: "Sil" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.url === `${R}/releases/v1.0.0`)).toBe(true));
  });

  it("readers see no write buttons; an empty list explains releases", async () => {
    mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(READER), [`GET ${R}/releases`]: list([release("v1.0.0")], false) });
    wrap(<ReleasesView />);
    const card = await screen.findByTestId("release-v1.0.0");
    expect(within(card).queryByRole("button")).toBeNull();
    expect(screen.queryByRole("link", { name: "Yeni sürüm" })).toBeNull();
    cleanup();
    mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(READER), [`GET ${R}/releases`]: list([], false) });
    wrap(<ReleasesView />);
    expect(await screen.findByText("Henüz sürüm yok.")).toBeTruthy();
  });

  it("detail page: unknown releases say so", async () => {
    nav.params = { namespace: "ayse", repo: "demo", tag: "v9.9.9" };
    mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(), [`GET ${R}/releases/v9.9.9`]: { status: 404, body: { message: "release_not_found" } } });
    wrap(<ReleaseDetail />);
    expect((await screen.findByRole("alert")).textContent).toBe("Sürüm bulunamadı.");
  });
});

describe("ReleaseForm (P8-08)", () => {
  it("checks the version, uses the target for a new tag, fills generated notes, publishes", async () => {
    nav.search = new URLSearchParams();
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/refs`]: REFS,
      [`POST ${R}/releases/generate-notes`]: { status: 200, body: { previousTag: "v1.0.0", markdown: "## Neler değişti\n\n- PR (#3), ayse\n", commitCount: 4, pullRequestCount: 1, truncated: false } },
      [`POST ${R}/releases`]: { status: 201, body: release("v1.1.0") },
    });
    wrap(<ReleaseForm mode="create" />);
    const form = await screen.findByRole("form", { name: "Yeni sürüm" });
    const version = within(form).getByLabelText("Sürüm (etiket)");
    fireEvent.change(version, { target: { value: "1.1" } });
    expect(form.textContent).toContain("Geçersiz sürüm");
    fireEvent.change(within(form).getByLabelText("Başlık"), { target: { value: "Bir bir" } });
    fireEvent.click(within(form).getByRole("button", { name: "Sürümü yayınla" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Sürüm v1.2.3 biçiminde olmalı (SemVer).");

    fireEvent.change(version, { target: { value: "v1.1.0" } });
    expect(form.textContent).toContain("Yeni etiket");
    fireEvent.change(within(form).getByLabelText("Hedef"), { target: { value: "develop" } });
    fireEvent.click(within(form).getByRole("button", { name: "Notları oluştur" }));
    await waitFor(() => expect((within(form).getByLabelText("Notlar") as HTMLTextAreaElement).value).toContain("- PR (#3), ayse"));
    expect(calls.find((c) => c.url.endsWith("/generate-notes"))?.body).toEqual({ tagName: "v1.1.0", target: "develop" });
    expect(form.textContent).toContain("v1.0.0 sürümünden bu yana 1 pull request, 4 commit.");
    fireEvent.click(within(form).getByRole("button", { name: "Önizle" }));
    expect(within(screen.getByTestId("notes-preview")).getByRole("heading", { name: "Neler değişti" })).toBeTruthy();

    fireEvent.click(within(form).getByRole("button", { name: "Sürümü yayınla" }));
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith("/ayse/demo/releases/tag/v1.1.0"));
    expect(calls.find((c) => c.method === "POST" && c.url === `${R}/releases`)?.body).toEqual({
      tagName: "v1.1.0",
      title: "Bir bir",
      notes: "## Neler değişti\n\n- PR (#3), ayse\n",
      prerelease: false,
      draft: false,
      target: "develop",
    });
  });

  it("an existing tag needs no target; a pre-release version forces the flag; drafts are saved as drafts", async () => {
    nav.search = new URLSearchParams({ tag: "v1.0.0" });
    const calls = mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(), [`GET ${R}/refs`]: REFS, [`POST ${R}/releases`]: { status: 201, body: release("v1.0.0") } });
    wrap(<ReleaseForm mode="create" />);
    const form = await screen.findByRole("form", { name: "Yeni sürüm" });
    expect((within(form).getByLabelText("Sürüm (etiket)") as HTMLInputElement).value).toBe("v1.0.0");
    expect(form.textContent).toContain("Mevcut etiket kullanılacak.");
    expect(within(form).queryByLabelText("Hedef")).toBeNull();
    fireEvent.change(within(form).getByLabelText("Başlık"), { target: { value: "Bir" } });
    fireEvent.click(within(form).getByRole("button", { name: "Taslak olarak kaydet" }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST")?.body).toEqual({ tagName: "v1.0.0", title: "Bir", notes: "", prerelease: false, draft: true }));

    cleanup();
    nav.search = new URLSearchParams({ tag: "v2.0.0-rc.1" });
    mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(), [`GET ${R}/refs`]: REFS });
    wrap(<ReleaseForm mode="create" />);
    const pre = await screen.findByRole("checkbox", { name: "Ön sürüm (pre-release)" });
    expect(pre).toHaveProperty("checked", true);
    expect(pre).toHaveProperty("disabled", true);
  });

  it("editing a published release keeps tag and target; sends only title, notes and pre-release", async () => {
    nav.params = { namespace: "ayse", repo: "demo", tag: "v1.0.0" };
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      [`GET ${R}`]: repo(),
      [`GET ${R}/refs`]: REFS,
      [`GET ${R}/releases/v1.0.0`]: { status: 200, body: release("v1.0.0", { notes: "eski" }) },
      [`PATCH ${R}/releases/v1.0.0`]: { status: 200, body: release("v1.0.0") },
    });
    wrap(<ReleaseForm mode="edit" />);
    const form = await screen.findByRole("form", { name: "Sürümü düzenle" });
    expect(within(form).getByLabelText("Sürüm (etiket)")).toHaveProperty("disabled", true);
    expect(within(form).queryByRole("button", { name: "Kaydet ve yayınla" })).toBeNull();
    fireEvent.change(within(form).getByLabelText("Notlar"), { target: { value: "yeni" } });
    fireEvent.click(within(form).getByRole("button", { name: "Kaydet" }));
    await waitFor(() => expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ title: "Sürüm v1.0.0", notes: "yeni", prerelease: false }));
  });

  it("readers are told they cannot manage releases", async () => {
    mockApi({ "GET /api/v1/auth/session": session, [`GET ${R}`]: repo(READER), [`GET ${R}/refs`]: REFS });
    wrap(<ReleaseForm mode="create" />);
    expect((await screen.findByRole("alert")).textContent).toBe("Sürüm yönetme yetkiniz yok (Maintainer ve üstü gerekir).");
  });
});
