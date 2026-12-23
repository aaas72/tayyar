import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/lib/session";
import { mockApi, sessionInfo } from "@/test-utils";
import { RepoView } from "./repo-view";
import { RepoSettings } from "./settings/repo-settings";

const nav = vi.hoisted(() => ({
  router: { replace: vi.fn(), push: vi.fn() },
  params: { namespace: "ayse", repo: "demo" } as { namespace: string; repo: string; spec?: string[] },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => nav.router,
  usePathname: () => "/ayse/demo",
  useParams: () => nav.params,
}));

beforeEach(() => {
  nav.router.replace.mockReset();
  nav.router.push.mockReset();
  nav.params = { namespace: "ayse", repo: "demo" };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const R = "/api/v1/repos/ayse/demo";
const OID = "1".repeat(40);
const session = (role = "USER") => ({ status: 200, body: sessionInfo({ role, mfaEnabled: true }) });
const wrap = (ui: React.ReactNode) => render(<SessionProvider>{ui}</SessionProvider>);

const repo = (access: object = {}, extra: object = {}) => ({
  id: "00000000-0000-7000-8000-00000000000a",
  namespace: "ayse",
  namespaceKind: "USER",
  slug: "demo",
  fullName: "ayse/demo",
  description: "Deneme reposu",
  defaultBranch: "main",
  isArchived: false,
  isEmpty: false,
  createdAt: new Date().toISOString(),
  access: { role: "OWNER", viaSystemRole: false, permissions: ["repository.read"], overridePermissions: [], ...access },
  cloneUrls: { https: "http://127.0.0.1:3000/ayse/demo.git", ssh: null },
  ...extra,
});
const REFS = {
  defaultBranch: "main",
  branches: [
    { name: "feature/x", oid: OID },
    { name: "main", oid: OID },
  ],
  tags: [{ name: "v1.0", oid: OID }],
};
const entry = (name: string, kind: string, path = name, size: number | null = 10) => ({ name, path, kind, mode: "100644", oid: OID, size });
const tree = (path = "", entries = [entry("src", "tree", "src", null), entry("README.md", "blob"), entry("lib", "submodule", "lib", null)]) => ({
  ref: "main",
  commit: { oid: OID, subject: "İlk commit", authorName: "Ayşe", authoredAt: new Date().toISOString() },
  path,
  entries,
  truncated: false,
});
const blob = (path: string, display: string, content: string | null) => ({
  ref: "main",
  commitOid: OID,
  path,
  name: path.split("/").at(-1),
  oid: OID,
  size: 12,
  display,
  content,
});

describe("RepoView", () => {
  it("shows the default branch: entries, last commit and the README", async () => {
    const calls = mockApi({
      "GET /api/v1/auth/session": session(),
      [`GET ${R}`]: { status: 200, body: repo() },
      [`GET ${R}/refs`]: { status: 200, body: REFS },
      [`GET ${R}/tree`]: { status: 200, body: tree() },
      [`GET ${R}/readme`]: { status: 200, body: { path: "README.md", name: "README.md", markdown: true, content: "# Merhaba\n\n![logo](docs/logo.png)" } },
    });
    wrap(<RepoView mode="home" />);
    expect((await screen.findByRole("link", { name: "src" })).getAttribute("href")).toBe("/ayse/demo/tree/main/src");
    expect(screen.getByRole("link", { name: "README.md" }).getAttribute("href")).toBe("/ayse/demo/blob/main/README.md");
    expect(screen.getByTestId("entry-lib").textContent).toContain("@ 1111111111");
    expect(screen.getByText("İlk commit")).toBeTruthy();
    expect((await screen.findByRole("heading", { name: "Merhaba" })).tagName).toBe("H1");
    expect(screen.getByRole("img", { name: "logo" }).getAttribute("src")).toBe("/raw/ayse/demo/main/docs/logo.png");
    expect(calls.find((c) => c.url.startsWith(`${R}/tree`))?.url).toBe(`${R}/tree?ref=main&path=`);
    // No settings tab for a reader.
    expect(screen.queryByRole("link", { name: "Ayarlar" })).toBeNull();
  });

  it("ADR-079: the sidebar shows contributors (linked when they have an account) and languages", async () => {
    mockApi({
      "GET /api/v1/auth/session": session(),
      [`GET ${R}`]: { status: 200, body: repo() },
      [`GET ${R}/refs`]: { status: 200, body: REFS },
      [`GET ${R}/tree`]: { status: 200, body: tree() },
      [`GET ${R}/contributors`]: {
        status: 200,
        body: {
          commit: OID,
          total: 16,
          truncated: false,
          contributors: [
            { name: "Ayşe", user: { username: "ayse", displayName: "Ayşe Yılmaz" }, commits: 12 },
            { name: "Dış Kişi", user: null, commits: 3 },
          ],
        },
      },
      [`GET ${R}/languages`]: {
        status: 200,
        body: { commit: OID, languages: [{ name: "TypeScript", color: "#3178c6", bytes: 750, percent: 75 }, { name: "CSS", color: "#663399", bytes: 250, percent: 25 }] },
      },
    });
    wrap(<RepoView mode="home" />);
    const people = await screen.findByRole("region", { name: "Katkıda bulunanlar" });
    expect(people.textContent).toContain("16");
    expect(screen.getByRole("link", { name: "Ayşe Yılmaz: 12 commit" }).getAttribute("href")).toBe("/ayse");
    expect(screen.getByRole("img", { name: "Dış Kişi: 3 commit" })).toBeTruthy();
    expect(people.textContent).toContain("+14 kişi daha");
    const langs = await screen.findByRole("region", { name: "Diller" });
    expect(langs.textContent).toContain("TypeScript");
    expect(langs.textContent).toContain("%75");
    const rects = screen.getByTestId("language-bar").querySelectorAll("rect");
    expect([...rects].map((r) => [r.getAttribute("x"), r.getAttribute("width"), r.getAttribute("fill")])).toEqual([
      ["0", "75", "#3178c6"],
      ["75", "25", "#663399"],
    ]);
  });

  it("ADR-065: a template shows its label and \"Bu şablonu kullan\"; an ordinary repository neither", async () => {
    mockApi({
      "GET /api/v1/auth/session": session(),
      [`GET ${R}`]: { status: 200, body: repo({}, { templateScope: "EVERYONE" }) },
      [`GET ${R}/refs`]: { status: 200, body: REFS },
      [`GET ${R}/tree`]: { status: 200, body: tree() },
      [`GET ${R}/readme`]: { status: 404, body: { message: "not_found" } },
    });
    wrap(<RepoView mode="home" />);
    const use = await screen.findByRole("link", { name: "Bu şablonu kullan" });
    expect(use.getAttribute("href")).toBe("/repos/new?template=ayse%2Fdemo");
    expect(screen.getByText("Kurumsal şablon")).toBeTruthy();
    cleanup();

    mockApi({
      "GET /api/v1/auth/session": session(),
      [`GET ${R}`]: { status: 200, body: repo({}, { templateScope: null }) },
      [`GET ${R}/refs`]: { status: 200, body: REFS },
      [`GET ${R}/tree`]: { status: 200, body: tree() },
      [`GET ${R}/readme`]: { status: 404, body: { message: "not_found" } },
    });
    wrap(<RepoView mode="home" />);
    await screen.findByRole("link", { name: "src" });
    expect(screen.queryByRole("link", { name: "Bu şablonu kullan" })).toBeNull();
    expect(screen.queryByText("Şablon")).toBeNull();
  });

  it("splits a ref containing / from the path and encodes odd names", async () => {
    nav.params = { namespace: "ayse", repo: "demo", spec: ["feature", "x", "src", "%C3%BC%20%C5%9F.txt"] };
    const calls = mockApi({
      "GET /api/v1/auth/session": session(),
      [`GET ${R}`]: { status: 200, body: repo() },
      [`GET ${R}/refs`]: { status: 200, body: REFS },
      [`GET ${R}/blob`]: { status: 200, body: blob("src/ü ş.txt", "text", "satır 1\nsatır 2\n") },
    });
    wrap(<RepoView mode="blob" />);
    const code = await screen.findByTestId("code");
    expect(code.querySelectorAll("tr")).toHaveLength(2);
    const query = new URL(calls.find((c) => c.url.startsWith(`${R}/blob`))!.url, "http://x").searchParams;
    expect(query.get("ref")).toBe("feature/x");
    expect(query.get("path")).toBe("src/ü ş.txt");
    expect(screen.getByRole("link", { name: "Ham" }).getAttribute("href")).toBe("/raw/ayse/demo/feature/x/src/%C3%BC%20%C5%9F.txt");
    expect((screen.getByLabelText("Dal veya etiket") as HTMLSelectElement).value).toBe("feature/x");
  });

  it("marks and scrolls to the line in the address (#L2, e.g. a code search result)", async () => {
    nav.params = { namespace: "ayse", repo: "demo", spec: ["main", "a.txt"] };
    window.history.replaceState(null, "", "/ayse/demo/blob/main/a.txt#L2");
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    mockApi({
      "GET /api/v1/auth/session": session(),
      [`GET ${R}`]: { status: 200, body: repo() },
      [`GET ${R}/refs`]: { status: 200, body: REFS },
      [`GET ${R}/blob`]: { status: 200, body: blob("a.txt", "text", "bir\niki\nüç\n") },
    });
    wrap(<RepoView mode="blob" />);
    const code = await screen.findByTestId("code");
    expect(code.querySelector("tr[aria-current=location]")?.id).toBe("L2");
    expect(scrolled).toHaveBeenCalled();
    window.history.replaceState(null, "", "/");
  });

  it("shows HTML and SVG files as text, never as markup", async () => {
    nav.params = { namespace: "ayse", repo: "demo", spec: ["main", "page.html"] };
    const html = '<script>alert("x")</script><img src=x onerror=alert(1)>';
    mockApi({
      "GET /api/v1/auth/session": session(),
      [`GET ${R}`]: { status: 200, body: repo() },
      [`GET ${R}/refs`]: { status: 200, body: REFS },
      [`GET ${R}/blob`]: { status: 200, body: blob("page.html", "text", html) },
    });
    const { container } = wrap(<RepoView mode="blob" />);
    expect((await screen.findByTestId("code")).textContent).toContain(html);
    expect(container.querySelector("script, img")).toBeNull();
  });

  it("shows images from /raw and offers downloads for binary and large files", async () => {
    for (const [display, text] of [["image", null], ["binary", "İkili dosya görüntülenemiyor."], ["too_large", "Dosya görüntüleme sınırını aşıyor."]] as const) {
      nav.params = { namespace: "ayse", repo: "demo", spec: ["main", "f.bin"] };
      mockApi({
        "GET /api/v1/auth/session": session(),
        [`GET ${R}`]: { status: 200, body: repo() },
        [`GET ${R}/refs`]: { status: 200, body: REFS },
        [`GET ${R}/blob`]: { status: 200, body: blob("f.bin", display, null) },
      });
      wrap(<RepoView mode="blob" />);
      if (text) {
        expect((await screen.findByText(text, { exact: false })).textContent).toContain(text);
        expect(screen.getByRole("link", { name: "İndir" }).getAttribute("href")).toBe("/raw/ayse/demo/main/f.bin");
      } else {
        expect((await screen.findByRole("img", { name: "f.bin" })).getAttribute("src")).toBe("/raw/ayse/demo/main/f.bin");
      }
      cleanup();
    }
  });

  it("an unknown ref, an empty repository and a hidden repository each get a message", async () => {
    nav.params = { namespace: "ayse", repo: "demo", spec: ["nope", "a.txt"] };
    mockApi({
      "GET /api/v1/auth/session": session(),
      [`GET ${R}`]: { status: 200, body: repo() },
      [`GET ${R}/refs`]: { status: 200, body: REFS },
    });
    wrap(<RepoView mode="blob" />);
    expect(await screen.findByText("Dal, etiket veya commit bulunamadı.")).toBeTruthy();
    cleanup();

    mockApi({
      "GET /api/v1/auth/session": session(),
      [`GET ${R}`]: { status: 200, body: repo({}, { isEmpty: true }) },
      [`GET ${R}/refs`]: { status: 200, body: { defaultBranch: "main", branches: [], tags: [] } },
    });
    wrap(<RepoView mode="home" />);
    expect(await screen.findByText(/Bu repo henüz boş/)).toBeTruthy();
    cleanup();

    mockApi({
      "GET /api/v1/auth/session": session(),
      [`GET ${R}`]: { status: 404, body: { message: "not_found" } },
      [`GET ${R}/refs`]: { status: 404, body: { message: "not_found" } },
    });
    wrap(<RepoView mode="home" />);
    expect(await screen.findByText("Repo bulunamadı ya da erişim yetkiniz yok.")).toBeTruthy();
  });

  it("ADR-067: who may push sees edit, delete and add buttons on branches only; readers and archived repositories do not", async () => {
    const push = { permissions: ["repository.read", "repository.push"] };
    const routes = (r: object, path: string) => ({
      "GET /api/v1/auth/session": session(),
      [`GET ${R}`]: { status: 200, body: r },
      [`GET ${R}/refs`]: { status: 200, body: REFS },
      [`GET ${R}/blob`]: { status: 200, body: blob(path, "text", "x\n") },
      [`GET ${R}/tree`]: { status: 200, body: tree() },
      [`GET ${R}/readme`]: { status: 404, body: { message: "readme_not_found" } },
    });
    nav.params = { namespace: "ayse", repo: "demo", spec: ["main", "docs", "a.md"] };
    mockApi(routes(repo(push), "docs/a.md"));
    wrap(<RepoView mode="blob" />);
    expect((await screen.findByRole("link", { name: "Dosyayı düzenle" })).getAttribute("href")).toBe("/ayse/demo/edit/main/docs/a.md");
    expect(screen.getByRole("button", { name: "Dosyayı sil" })).toBeTruthy();
    cleanup();

    nav.params = { namespace: "ayse", repo: "demo", spec: ["main", "src"] };
    mockApi(routes(repo(push), ""));
    wrap(<RepoView mode="tree" />);
    expect(await screen.findByLabelText("Dosya ekle")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Yeni dosya oluştur/ }).getAttribute("href")).toBe("/ayse/demo/new/main/src");
    expect(screen.getByRole("link", { name: /Dosya yükle/ }).getAttribute("href")).toBe("/ayse/demo/upload/main/src");
    cleanup();

    // a tag, a reader, an archived repository: nothing to commit to
    for (const [r, spec] of [
      [repo(push), ["v1.0", "a.txt"]],
      [repo(), ["main", "a.txt"]],
      [repo(push, { isArchived: true }), ["main", "a.txt"]],
    ] as const) {
      nav.params = { namespace: "ayse", repo: "demo", spec: [...spec] };
      mockApi(routes(r, "a.txt"));
      wrap(<RepoView mode="blob" />);
      await screen.findByTestId("code");
      expect(screen.queryByRole("link", { name: "Dosyayı düzenle" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Dosyayı sil" })).toBeNull();
      cleanup();
    }

    // an empty repository offers its first file
    mockApi({
      "GET /api/v1/auth/session": session(),
      [`GET ${R}`]: { status: 200, body: repo(push, { isEmpty: true }) },
      [`GET ${R}/refs`]: { status: 200, body: { defaultBranch: "main", branches: [], tags: [] } },
    });
    wrap(<RepoView mode="home" />);
    expect((await screen.findByRole("link", { name: "Yeni dosya oluştur" })).getAttribute("href")).toBe("/ayse/demo/new/main");
    expect(screen.getByRole("link", { name: "Dosya yükle" }).getAttribute("href")).toBe("/ayse/demo/upload/main");
  });

  it("a file under /tree redirects to /blob", async () => {
    nav.params = { namespace: "ayse", repo: "demo", spec: ["main", "README.md"] };
    mockApi({
      "GET /api/v1/auth/session": session(),
      [`GET ${R}`]: { status: 200, body: repo() },
      [`GET ${R}/refs`]: { status: 200, body: REFS },
      [`GET ${R}/tree`]: { status: 400, body: { message: "not_a_directory" } },
      [`GET ${R}/readme`]: { status: 400, body: { message: "not_a_directory" } },
    });
    wrap(<RepoView mode="tree" />);
    await waitFor(() => expect(nav.router.replace).toHaveBeenCalledWith("/ayse/demo/blob/main/README.md"));
  });
});

describe("RepoSettings", () => {
  const ALL = ["repository.read", "repository.settings", "repository.archive", "repository.transfer", "repository.delete"];
  const TARGETS = [
    { path: "ayse", kind: "USER", name: "Ayşe" },
    { path: "odeme", kind: "PROJECT", name: "Ödeme" },
  ];

  it("OWNER sees every section; transfer offers creatable namespaces except the current one", async () => {
    const calls = mockApi({
      "GET /api/v1/auth/session": session(),
      [`GET ${R}`]: { status: 200, body: repo({ permissions: ALL }) },
      "GET /api/v1/namespaces/creatable": { status: 200, body: TARGETS },
      [`POST ${R}/transfer`]: { status: 200, body: repo({ permissions: ALL }, { namespace: "odeme", fullName: "odeme/demo" }) },
      [`PATCH ${R}`]: { status: 200, body: repo({ permissions: ALL }, { description: "yeni" }) },
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    wrap(<RepoSettings />);
    const form = await screen.findByRole("form", { name: "Sahipliği devret" });
    const options = [...form.querySelectorAll("option")].map((o) => o.value);
    expect(options).toEqual(["odeme"]);
    for (const name of ["Repo açıklaması", "Repoyu sil"]) expect(screen.getByRole("form", { name })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Arşivle" })).toBeTruthy();

    fireEvent.submit(form);
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith("/odeme/demo"));
    expect(calls.find((c) => c.url === `${R}/transfer`)?.body).toEqual({ namespace: "odeme" });
  });

  it("ADR-064: the secret scan is on by default; turning it off sends a PATCH", async () => {
    const calls = mockApi({
      "GET /api/v1/auth/session": session(),
      [`GET ${R}`]: { status: 200, body: repo({ permissions: ["repository.read", "repository.settings"] }, { secretScanEnabled: true }) },
      "GET /api/v1/namespaces/creatable": { status: 200, body: TARGETS },
      [`PATCH ${R}`]: { status: 200, body: repo({ permissions: ["repository.read", "repository.settings"] }, { secretScanEnabled: false }) },
    });
    wrap(<RepoSettings />);
    const box = (await screen.findByRole("checkbox", { name: /Push'ta secret taraması/ })) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    expect(await screen.findByText("Secret taraması kapatıldı.")).toBeTruthy();
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ secretScanEnabled: false });
    expect(((await screen.findByRole("checkbox", { name: /Push'ta secret taraması/ })) as HTMLInputElement).checked).toBe(false);
  });

  it("ADR-065: a repository admin marks a template; only a system ADMIN may pick \"Kurumsal şablon\"", async () => {
    const perms = { permissions: ["repository.read", "repository.settings"] };
    const calls = mockApi({
      "GET /api/v1/auth/session": session(),
      [`GET ${R}`]: { status: 200, body: repo(perms, { templateScope: null }) },
      "GET /api/v1/namespaces/creatable": { status: 200, body: TARGETS },
      [`PATCH ${R}`]: { status: 200, body: repo(perms, { templateScope: "MEMBERS" }) },
    });
    wrap(<RepoSettings />);
    const none = (await screen.findByRole("radio", { name: "Şablon değil" })) as HTMLInputElement;
    expect(none.checked).toBe(true);
    expect((screen.getByRole("radio", { name: "Kurumsal şablon" }) as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: /^Şablon$/ }));
    expect(await screen.findByText("Repo şablon oldu.")).toBeTruthy();
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ templateScope: "MEMBERS" });
    expect(((await screen.findByRole("radio", { name: /^Şablon$/ })) as HTMLInputElement).checked).toBe(true);
    cleanup();

    const adminCalls = mockApi({
      "GET /api/v1/auth/session": session("ADMIN"),
      [`GET ${R}`]: { status: 200, body: repo(perms, { templateScope: "MEMBERS" }) },
      "GET /api/v1/namespaces/creatable": { status: 200, body: TARGETS },
      [`PATCH ${R}`]: { status: 200, body: repo(perms, { templateScope: "EVERYONE" }) },
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    wrap(<RepoSettings />);
    const everyone = (await screen.findByRole("radio", { name: "Kurumsal şablon" })) as HTMLInputElement;
    expect(everyone.disabled).toBe(false);
    fireEvent.click(everyone);
    expect(adminCalls.some((c) => c.method === "PATCH")).toBe(false);
    fireEvent.click(everyone);
    expect(await screen.findByText("Repo kurumsal şablon oldu.")).toBeTruthy();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(adminCalls.find((c) => c.method === "PATCH")?.body).toEqual({ templateScope: "EVERYONE" });
  });

  it("ADR-065: a non-member ADMIN changes the template scope from administration, with a reason", async () => {
    const admin = { role: null, viaSystemRole: true, permissions: ["repository.read"], overridePermissions: ["repository.archive", "repository.transfer", "repository.delete"] };
    const calls = mockApi({
      "GET /api/v1/auth/session": session("ADMIN"),
      [`GET ${R}`]: { status: 200, body: repo(admin, { templateScope: "MEMBERS" }) },
      "GET /api/v1/namespaces/creatable": { status: 200, body: TARGETS },
      "PUT /api/v1/admin/repos/ayse/demo/template": { status: 200, body: repo(admin, { templateScope: "EVERYONE" }) },
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const prompt = vi.spyOn(window, "prompt").mockReturnValueOnce(null).mockReturnValueOnce("Kurumsal site şablonu");
    wrap(<RepoSettings />);
    const everyone = (await screen.findByRole("radio", { name: "Kurumsal şablon" })) as HTMLInputElement;
    expect(screen.queryByRole("form", { name: "Repo açıklaması" })).toBeNull();
    fireEvent.click(everyone);
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    fireEvent.click(everyone);
    expect(await screen.findByText("Repo kurumsal şablon oldu.")).toBeTruthy();
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ scope: "EVERYONE", reason: "Kurumsal site şablonu" });
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it("MAINTAINER only edits the description", async () => {
    mockApi({
      "GET /api/v1/auth/session": session(),
      [`GET ${R}`]: { status: 200, body: repo({ role: "MAINTAINER", permissions: ["repository.read", "repository.settings"] }) },
      "GET /api/v1/namespaces/creatable": { status: 200, body: TARGETS },
    });
    wrap(<RepoSettings />);
    expect(await screen.findByRole("form", { name: "Repo açıklaması" })).toBeTruthy();
    expect(screen.queryByRole("form", { name: "Sahipliği devret" })).toBeNull();
    expect(screen.queryByRole("form", { name: "Repoyu sil" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Arşivle" })).toBeNull();
  });

  it("an ADMIN override asks for a reason and sends it; cancelling sends nothing", async () => {
    const admin = { role: null, viaSystemRole: true, overridePermissions: ["repository.archive", "repository.transfer", "repository.delete"] };
    const calls = mockApi({
      "GET /api/v1/auth/session": session("ADMIN"),
      [`GET ${R}`]: { status: 200, body: repo(admin) },
      "GET /api/v1/namespaces/creatable": { status: 200, body: [] },
      [`POST ${R}/archive`]: { status: 200, body: repo(admin, { isArchived: true }) },
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const prompt = vi.spyOn(window, "prompt").mockReturnValueOnce(null).mockReturnValueOnce("Proje kapandı");
    wrap(<RepoSettings />);
    expect(await screen.findByText(/Bu reponun üyesi değilsiniz/)).toBeTruthy();
    expect(screen.queryByRole("form", { name: "Repo açıklaması" })).toBeNull();
    // Free-text target for an override.
    expect(screen.getByLabelText("Hedef (kullanıcı adı veya proje adresi)")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Arşivle" }));
    expect(calls.some((c) => c.url === `${R}/archive`)).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Arşivle" }));
    await screen.findByText("Repo arşivlendi.");
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(calls.find((c) => c.url === `${R}/archive`)?.body).toEqual({ reason: "Proje kapandı" });
  });

  const collaborator = (userId: string, username: string, role: string) => ({
    userId,
    username,
    displayName: username.toUpperCase(),
    status: "ACTIVE",
    role,
    grantedAt: new Date().toISOString(),
  });
  const C1 = "00000000-0000-7000-8000-0000000000c1";
  const C2 = "00000000-0000-7000-8000-0000000000c2";
  const COLLABS = [collaborator(C1, "mehmet", "MAINTAINER"), collaborator(C2, "zeynep", "REPORTER")];

  it("OWNER adds collaborators with any non-owner role and changes roles", async () => {
    const calls = mockApi({
      "GET /api/v1/auth/session": session(),
      [`GET ${R}`]: { status: 200, body: repo({ permissions: [...ALL, "member.manage"] }) },
      "GET /api/v1/namespaces/creatable": { status: 200, body: TARGETS },
      [`GET ${R}/collaborators`]: { status: 200, body: COLLABS },
      [`POST ${R}/collaborators`]: { status: 201, body: collaborator(C2, "ali", "DEVELOPER") },
      [`POST ${R}/collaborators/${C2}/role`]: { status: 200, body: collaborator(C2, "zeynep", "DEVELOPER") },
    });
    wrap(<RepoSettings />);
    const form = await screen.findByRole("form", { name: "Ek erişim ver" });
    expect([...form.querySelectorAll("select option")].map((o) => o.getAttribute("value"))).toEqual(["MAINTAINER", "DEVELOPER", "REPORTER"]);
    fireEvent.change(form.querySelector("input")!, { target: { value: "ali" } });
    fireEvent.change(form.querySelector("select")!, { target: { value: "DEVELOPER" } });
    fireEvent.submit(form);
    await screen.findByText("Ek erişim verildi.");
    expect(calls.find((c) => c.method === "POST" && c.url === `${R}/collaborators`)?.body).toEqual({ username: "ali", role: "DEVELOPER" });
    fireEvent.change(await screen.findByLabelText("zeynep rolü"), { target: { value: "DEVELOPER" } });
    await screen.findByText("Rol güncellendi.");
    expect(calls.find((c) => c.url === `${R}/collaborators/${C2}/role`)?.body).toEqual({ role: "DEVELOPER" });
  });

  it("a MAINTAINER only touches lower roles; a reader sees no collaborator section", async () => {
    mockApi({
      "GET /api/v1/auth/session": session(),
      [`GET ${R}`]: { status: 200, body: repo({ role: "MAINTAINER", permissions: ["repository.read", "repository.settings", "member.manage"] }) },
      "GET /api/v1/namespaces/creatable": { status: 200, body: [] },
      [`GET ${R}/collaborators`]: { status: 200, body: COLLABS },
    });
    wrap(<RepoSettings />);
    const row = await screen.findByTestId("collaborator-zeynep");
    expect(row.querySelector("select")).toBeTruthy();
    expect(screen.getByTestId("collaborator-mehmet").querySelector("select, button")).toBeNull();
    const form = screen.getByRole("form", { name: "Ek erişim ver" });
    expect([...form.querySelectorAll("select option")].map((o) => o.getAttribute("value"))).toEqual(["DEVELOPER", "REPORTER"]);
  });

  it("an ADMIN override removes a collaborator with a reason", async () => {
    const admin = { role: null, viaSystemRole: true, overridePermissions: ["member.manage", "repository.delete"] };
    const calls = mockApi({
      "GET /api/v1/auth/session": session("ADMIN"),
      [`GET ${R}`]: { status: 200, body: repo(admin) },
      "GET /api/v1/namespaces/creatable": { status: 200, body: [] },
      [`GET ${R}/collaborators`]: { status: 200, body: COLLABS },
      [`DELETE ${R}/collaborators/${C1}`]: { status: 204 },
    });
    vi.spyOn(window, "prompt").mockReturnValue("Çalışan ayrıldı");
    wrap(<RepoSettings />);
    const row = await screen.findByTestId("collaborator-mehmet");
    fireEvent.click(row.querySelector("button")!);
    await screen.findByText("Ek erişim kaldırıldı.");
    expect(calls.find((c) => c.method === "DELETE")?.body).toEqual({ reason: "Çalışan ayrıldı" });
  });

  it("delete needs the full name typed", async () => {
    const calls = mockApi({
      "GET /api/v1/auth/session": session(),
      [`GET ${R}`]: { status: 200, body: repo({ permissions: ALL }) },
      "GET /api/v1/namespaces/creatable": { status: 200, body: TARGETS },
      [`DELETE ${R}`]: { status: 204 },
    });
    wrap(<RepoSettings />);
    const form = await screen.findByRole("form", { name: "Repoyu sil" });
    const input = form.querySelector("input")!;
    fireEvent.change(input, { target: { value: "demo" } });
    fireEvent.submit(form);
    expect(await screen.findByText("Onay için repo adını tam olarak yazın.")).toBeTruthy();
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    fireEvent.change(input, { target: { value: "ayse/demo" } });
    fireEvent.submit(form);
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith("/repos"));
    expect(calls.find((c) => c.method === "DELETE")?.body).toEqual({});
  });
});
