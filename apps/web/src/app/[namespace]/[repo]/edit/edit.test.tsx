import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockApi } from "@/test-utils";
import { UploadView } from "../upload/upload-view";
import { FileActions } from "./file-actions";
import { FileEditor } from "./file-editor";

const nav = vi.hoisted(() => ({ router: { replace: vi.fn(), push: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => nav.router, usePathname: () => "/ayse/demo", useParams: () => ({ namespace: "ayse", repo: "demo" }) }));

beforeEach(() => {
  nav.router.push.mockReset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const C = "/api/v1/repos/ayse/demo/commits";
const HEAD = "a".repeat(40);
const NEW = "b".repeat(40);
const repo = {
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
  access: { role: "DEVELOPER", viaSystemRole: false, permissions: ["repository.read", "repository.push"], overridePermissions: [] },
  cloneUrls: { https: "http://localhost/ayse/demo.git", ssh: null },
} as never;
const file = (extra: object = {}) => ({ oid: "c".repeat(40), size: 12, editable: true, reason: null, eol: "lf", bom: false, content: "# Kurulum\nAdım 1\n", ...extra });
const context = (extra: object = {}) =>
  ({
    branch: "main",
    headOid: HEAD,
    canCommit: true,
    directAllowed: true,
    directBlocked: null,
    suggestedBranch: "ayse-patch-1",
    file: file(),
    limits: { fileBytes: 1024, totalBytes: 2048, files: 3 },
    ...extra,
  }) as never;
const editor = () => screen.getByRole("textbox", { name: "Dosya içeriği" });
const openDialog = () => {
  fireEvent.click(screen.getByRole("button", { name: "Değişiklikleri kaydet…" }));
  return screen.getByRole("dialog");
};

describe("FileEditor", () => {
  it("edits a file and commits it to the branch; line ends and BOM come back", async () => {
    const calls = mockApi({ [`POST ${C}`]: { status: 201, body: { commit: NEW, branch: "main", pullRequest: null } } });
    render(<FileEditor repo={repo} context={context({ file: file({ eol: "crlf", bom: true }) })} mode="edit" path="docs/kurulum.md" />);
    expect((editor() as HTMLTextAreaElement).value).toBe("# Kurulum\nAdım 1\n");
    expect(screen.getByRole("button", { name: "Değişiklikleri kaydet…" }).hasAttribute("disabled")).toBe(true);
    fireEvent.change(editor(), { target: { value: "# Kurulum\nAdım 1\nAdım 2\n" } });
    const dialog = openDialog();
    expect((within(dialog).getByLabelText("Commit mesajı") as HTMLInputElement).value).toBe("kurulum.md güncellendi");
    expect((within(dialog).getByRole("radio", { name: /Doğrudan main dalına/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("Açıklama (isteğe bağlı)"), { target: { value: "Yeni adım." } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Değişiklikleri commit et" }));
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith("/ayse/demo/blob/main/docs/kurulum.md"));
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      branch: "main",
      baseOid: HEAD,
      message: "kurulum.md güncellendi",
      description: "Yeni adım.",
      changes: [{ op: "put", path: "docs/kurulum.md", encoding: "utf8", content: "﻿# Kurulum\r\nAdım 1\r\nAdım 2\r\n" }],
      target: { kind: "direct" },
    });
  });

  it("on a protected branch offers only a new branch, and goes to the pull request", async () => {
    const calls = mockApi({ [`POST ${C}`]: { status: 201, body: { commit: NEW, branch: "ayse-patch-1", pullRequest: 7 } } });
    render(<FileEditor repo={repo} context={context({ directAllowed: false, directBlocked: "pull_request_required" })} mode="edit" path="README.md" />);
    expect(screen.getByText(/dalı korumalı; değişiklikleriniz yeni bir dala gidecek/)).toBeTruthy();
    fireEvent.change(editor(), { target: { value: "x\n" } });
    const dialog = openDialog();
    const direct = within(dialog).getByRole("radio", { name: /Doğrudan main dalına/ }) as HTMLInputElement;
    expect(direct.disabled).toBe(true);
    expect(within(dialog).getByText("Bu dal korumalı: değişiklikler pull request ile gelmeli.")).toBeTruthy();
    expect((within(dialog).getByLabelText("Yeni dal adı") as HTMLInputElement).value).toBe("ayse-patch-1");
    fireEvent.click(within(dialog).getByRole("button", { name: "Dal oluştur ve PR aç" }));
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith("/ayse/demo/pull/7"));
    expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({ target: { kind: "branch", branch: "ayse-patch-1" } });
  });

  it("shows a concurrent change and secret findings without losing the text", async () => {
    let answer: { status: number; body: object } = { status: 409, body: { message: "file_changed", paths: ["README.md"] } };
    mockApi({ [`POST ${C}`]: () => answer });
    render(<FileEditor repo={repo} context={context()} mode="edit" path="README.md" />);
    fireEvent.change(editor(), { target: { value: "benim metnim\n" } });
    const dialog = openDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Değişiklikleri commit et" }));
    expect(await within(dialog).findByText(/Siz düzenlerken bu dosyalar dalda değişti/)).toBeTruthy();
    expect(within(dialog).getByTestId("changed-paths").textContent).toBe("README.md");
    answer = { status: 422, body: { message: "secret_detected", findings: [{ path: "README.md", line: 1, label: "AWS erişim anahtarı", preview: "AKIA… (20 karakter)" }], more: 0 } };
    fireEvent.click(within(dialog).getByRole("button", { name: "Değişiklikleri commit et" }));
    expect(await within(dialog).findByText("README.md:1 · AWS erişim anahtarı · AKIA… (20 karakter)")).toBeTruthy();
    expect(nav.router.push).not.toHaveBeenCalled();
    expect((editor() as HTMLTextAreaElement).value).toBe("benim metnim\n");
  });

  it("renames by editing the path; the diff and the preview tabs show the change", async () => {
    const calls = mockApi({ [`POST ${C}`]: { status: 201, body: { commit: NEW, branch: "main", pullRequest: null } } });
    render(<FileEditor repo={repo} context={context()} mode="edit" path="docs/kurulum.md" />);
    fireEvent.change(screen.getByLabelText("Dosya yolu"), { target: { value: "rehber/kurulum.md" } });
    fireEvent.change(editor(), { target: { value: "# Kurulum\nAdım bir\n" } });
    fireEvent.click(screen.getByRole("tab", { name: "Değişiklikler" }));
    expect(screen.getByText("Adım bir")).toBeTruthy();
    expect(screen.getByText("Adım 1")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Önizleme" }));
    expect(screen.getByRole("heading", { name: "Kurulum" })).toBeTruthy();
    const dialog = openDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Değişiklikleri commit et" }));
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith("/ayse/demo/blob/main/rehber/kurulum.md"));
    expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({ changes: [{ op: "put", path: "rehber/kurulum.md", from: "docs/kurulum.md" }] });
  });

  it("refuses unsafe paths before anything is sent", () => {
    render(<FileEditor repo={repo} context={context()} mode="edit" path="README.md" />);
    for (const bad of ["../x.md", ".git/config", "/etc/passwd", "a//b"]) {
      fireEvent.change(screen.getByLabelText("Dosya yolu"), { target: { value: bad } });
      expect(screen.getByRole("alert").textContent).toMatch(/Geçersiz yol/);
      expect(screen.getByRole("button", { name: "Değişiklikleri kaydet…" }).hasAttribute("disabled")).toBe(true);
    }
  });

  it("creates a new file in the folder it was opened from", async () => {
    const calls = mockApi({ [`POST ${C}`]: { status: 201, body: { commit: NEW, branch: "main", pullRequest: null } } });
    render(<FileEditor repo={repo} context={context({ file: null })} mode="new" path="docs" />);
    const path = screen.getByLabelText("Dosya yolu") as HTMLInputElement;
    expect(path.value).toBe("docs/");
    fireEvent.change(path, { target: { value: "docs/sss.md" } });
    fireEvent.change(editor(), { target: { value: "# SSS\n" } });
    const dialog = openDialog();
    expect((within(dialog).getByLabelText("Commit mesajı") as HTMLInputElement).value).toBe("sss.md oluşturuldu");
    fireEvent.click(within(dialog).getByRole("button", { name: "Değişiklikleri commit et" }));
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith("/ayse/demo/blob/main/docs/sss.md"));
    expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({ changes: [{ op: "put", path: "docs/sss.md", create: true, encoding: "utf8", content: "# SSS\n" }] });
  });

  it("explains files it cannot edit and callers who cannot commit", () => {
    render(<FileEditor repo={repo} context={context({ file: file({ editable: false, reason: "binary", content: null }) })} mode="edit" path="logo.png" />);
    expect(screen.getByRole("alert").textContent).toMatch(/İkili dosya tarayıcıda düzenlenemez/);
    cleanup();
    render(<FileEditor repo={repo} context={context({ canCommit: false, directAllowed: false })} mode="edit" path="README.md" />);
    expect(screen.getByRole("alert").textContent).toMatch(/değişiklik yapma yetkiniz yok/);
    expect(screen.queryByRole("textbox", { name: "Dosya içeriği" })).toBeNull();
    cleanup();
    render(<FileEditor repo={repo} context={context({ file: null })} mode="edit" path="docs/yok.md" />);
    expect(screen.getByRole("alert").textContent).toMatch(/Bu dalda böyle bir dosya yok/);
    expect(screen.getByRole("link", { name: "Klasöre dön" }).getAttribute("href")).toBe("/ayse/demo/tree/main/docs");
  });

  it("asks before leaving with unsaved changes", () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    render(<FileEditor repo={repo} context={context()} mode="edit" path="README.md" />);
    fireEvent.change(editor(), { target: { value: "değişti\n" } });
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole("link", { name: "Vazgeç" }));
    expect(confirm).toHaveBeenCalledWith("Kaydedilmemiş değişiklikler kaybolacak. Çıkılsın mı?");
  });
});

describe("UploadView", () => {
  const pick = (files: File[]) => fireEvent.change(screen.getByLabelText("dosya seçin"), { target: { files } });

  it("uploads files into the folder as one commit, contents in base64", async () => {
    const calls = mockApi({ [`POST ${C}`]: { status: 201, body: { commit: NEW, branch: "main", pullRequest: null } } });
    render(<UploadView repo={repo} context={context({ file: null })} dir="görseller" />);
    pick([new File([new Uint8Array([0, 255])], "logo.png"), new File(["merhaba\n"], "not.txt")]);
    const list = screen.getByRole("list", { name: "Seçilen dosyalar" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    const dialog = openDialog();
    expect((within(dialog).getByLabelText("Commit mesajı") as HTMLInputElement).value).toBe("2 dosya yüklendi");
    fireEvent.click(within(dialog).getByRole("button", { name: "Değişiklikleri commit et" }));
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith("/ayse/demo/tree/main/g%C3%B6rseller"));
    expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({
      changes: [
        { op: "put", path: "görseller/logo.png", encoding: "base64", content: "AP8=" },
        { op: "put", path: "görseller/not.txt", encoding: "base64", content: "bWVyaGFiYQo=" },
      ],
    });
  });

  it("flags files past the limits and keeps the commit button off", () => {
    render(<UploadView repo={repo} context={context({ file: null })} dir="" />);
    pick([new File([new Uint8Array(2000)], "büyük.bin")]);
    expect(screen.getByText("çok büyük")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Değişiklikleri kaydet…" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "büyük.bin kaldır" }));
    pick([1, 2, 3, 4].map((i) => new File(["x"], `f${i}.txt`)));
    expect(screen.getByText("En fazla 3 dosya yüklenebilir; 4 dosya seçildi.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Değişiklikleri kaydet…" }).hasAttribute("disabled")).toBe(true);
  });
});

describe("FileActions", () => {
  it("deletes a file after the commit dialog", async () => {
    const calls = mockApi({
      "GET /api/v1/repos/ayse/demo/edit-context": { status: 200, body: context() },
      [`POST ${C}`]: { status: 201, body: { commit: NEW, branch: "main", pullRequest: null } },
    });
    render(<FileActions repo={repo} branch="main" path="docs/eski.md" editable />);
    expect(screen.getByRole("link", { name: "Dosyayı düzenle" }).getAttribute("href")).toBe("/ayse/demo/edit/main/docs/eski.md");
    fireEvent.click(screen.getByRole("button", { name: "Dosyayı sil" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Dosyayı sil" })).toBeTruthy();
    expect((within(dialog).getByLabelText("Commit mesajı") as HTMLInputElement).value).toBe("eski.md silindi");
    fireEvent.click(within(dialog).getByRole("button", { name: "Değişiklikleri commit et" }));
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith("/ayse/demo/tree/main/docs"));
    expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({ changes: [{ op: "delete", path: "docs/eski.md" }], baseOid: HEAD });
  });
});
