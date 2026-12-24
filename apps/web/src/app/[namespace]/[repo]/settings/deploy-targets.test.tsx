import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Repository } from "@tayyar/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "@/i18n";
import { syncCurrentLocale } from "@/i18n/dictionaries";
import { mockApi } from "@/test-utils";
import { DeployTargets, isOnline } from "./deploy-targets";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const BASE = "/api/v1/repos/ayse/demo/deploy-targets";
const SHA = "a".repeat(40);
const repo = { fullName: "ayse/demo", defaultBranch: "main", isArchived: false } as Repository;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const target = (id: string, over: object = {}) => ({
  id: `00000000-0000-7000-8000-00000000000${id}`,
  name: `sunucu-${id}`,
  branch: "main",
  directory: "/var/www/site",
  command: "",
  prefix: "tyrd_Ab3dE6gH",
  createdAt: ago(600),
  createdBy: "ayse",
  lastSeenAt: null,
  lastDeployedAt: null,
  lastDeployedSha: null,
  lastStatus: null,
  lastFailure: null,
  ...over,
});
const COMMAND = "curl -fsSL https://git.example.test/api/v1/deploy/connect/AbCdEfGhIjKlMnOpQrStUvWx | sh";

/** "Connect a server" (ADR-082). */
describe("DeployTargets", () => {
  it("lists servers: never seen, deployed, and failed with the reason", async () => {
    mockApi({
      [`GET ${BASE}`]: {
        status: 200,
        body: {
          items: [
            target("1"),
            target("2", { lastSeenAt: ago(1), lastDeployedAt: ago(5), lastDeployedSha: SHA, lastStatus: "SUCCESS", command: "npm run build" }),
            target("3", { lastSeenAt: ago(30), lastDeployedAt: ago(40), lastDeployedSha: SHA, lastStatus: "FAILURE", lastFailure: "command_failed" }),
          ],
        },
      },
    });
    render(<DeployTargets repo={repo} branches={["main", "gelistirme"]} />);
    const never = await screen.findByTestId("deploy-target-00000000-0000-7000-8000-000000000001");
    expect(never.textContent).toContain("bağlantı yok");
    expect(never.textContent).toContain("henüz yayın yok");
    const ok = within(screen.getByTestId("deploy-target-00000000-0000-7000-8000-000000000002"));
    expect(ok.getByText("bağlı")).toBeTruthy();
    expect(ok.getByRole("link", { name: "aaaaaaa" }).getAttribute("href")).toBe(`/ayse/demo/commit/${SHA}`);
    expect(ok.getByText("Başarılı")).toBeTruthy();
    expect(ok.getByText("npm run build")).toBeTruthy();
    const failed = screen.getByTestId("deploy-target-00000000-0000-7000-8000-000000000003");
    expect(failed.textContent).toContain("bağlantı yok");
    expect(failed.textContent).toContain("Başarısız: Güncellemeden sonra çalışan komut hata verdi.");
  });

  it("a server is online only while it keeps asking", () => {
    expect(isOnline({ lastSeenAt: null })).toBe(false);
    expect(isOnline({ lastSeenAt: ago(2) })).toBe(true);
    expect(isOnline({ lastSeenAt: ago(11) })).toBe(false);
  });

  it("refuses a relative folder; then asks for the command and shows it with the steps", async () => {
    const calls = mockApi({
      [`GET ${BASE}`]: { status: 200, body: { items: [] } },
      [`POST ${BASE}/link`]: { status: 201, body: { command: COMMAND, url: COMMAND.split(" ")[2], expiresAt: new Date(Date.now() + 600_000).toISOString() } },
    });
    render(<DeployTargets repo={repo} branches={["main", "gelistirme"]} />);
    const form = await screen.findByRole("form", { name: "Sunucu bağla" });
    expect(await screen.findByText("Bu repoya bağlı sunucu yok.")).toBeTruthy();
    fireEvent.change(within(form).getByLabelText("Sunucudaki klasör"), { target: { value: "www/site" } });
    fireEvent.submit(form);
    expect((await screen.findByRole("alert")).textContent).toContain("Tam yol");
    expect(calls.some((c) => c.method === "POST")).toBe(false);

    fireEvent.change(within(form).getByLabelText("Dal"), { target: { value: "gelistirme" } });
    fireEvent.change(within(form).getByLabelText("Sunucudaki klasör"), { target: { value: "/var/www/site" } });
    fireEvent.change(within(form).getByLabelText(/Güncellemeden sonra çalışacak komut/), { target: { value: " npm ci " } });
    fireEvent.submit(form);
    const box = await screen.findByLabelText<HTMLInputElement>("Sunucu bağlama komutu");
    expect(box.value).toBe(COMMAND);
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ branch: "gelistirme", directory: "/var/www/site", command: "npm ci" });
    expect(screen.getByText(/tek kullanımlıktır ve 10 dakika geçerlidir/)).toBeTruthy();
    expect(screen.getByText("Sunucuya SSH ile bağlanın.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Komutu kopyala" })).toBeTruthy();
  });

  it("removes a server after a confirmation, shows the API's error, and reloads on demand", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    const id = "00000000-0000-7000-8000-000000000001";
    const calls = mockApi({
      [`GET ${BASE}`]: { status: 200, body: { items: [target("1")] } },
      [`DELETE ${BASE}/${id}`]: { status: 204 },
      [`POST ${BASE}/link`]: { status: 409, body: { message: "too_many_deploy_targets" } },
    });
    render(<DeployTargets repo={repo} branches={["main"]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Bağlantıyı kaldır" }));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Bağlantıyı kaldır" }));
    expect(await screen.findByText("sunucu-1 bağlantısı kaldırıldı.")).toBeTruthy();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.url)).toEqual([`${BASE}/${id}`]);

    const gets = () => calls.filter((c) => c.method === "GET").length;
    const before = gets();
    fireEvent.click(screen.getByRole("button", { name: "Listeyi yenile" }));
    await vi.waitFor(() => expect(gets()).toBe(before + 1));

    const form = screen.getByRole("form", { name: "Sunucu bağla" });
    fireEvent.change(within(form).getByLabelText("Sunucudaki klasör"), { target: { value: "/srv/app" } });
    fireEvent.submit(form);
    expect((await screen.findByRole("alert")).textContent).toContain("en çok 20 sunucu");
  });
});

describe("DeployTargets in English (ADR-084)", () => {
  afterEach(() => syncCurrentLocale("tr"));

  it("shows the folder rule and the failure reason from the English dictionary", async () => {
    const calls = mockApi({
      [`GET ${BASE}`]: {
        status: 200,
        body: { items: [target("3", { lastSeenAt: ago(30), lastDeployedAt: ago(40), lastDeployedSha: SHA, lastStatus: "FAILURE", lastFailure: "fetch_failed" })] },
      },
    });
    render(
      <LocaleProvider initial="en">
        <DeployTargets repo={repo} branches={["main"]} />
      </LocaleProvider>,
    );
    const failed = await screen.findByTestId("deploy-target-00000000-0000-7000-8000-000000000003");
    expect(failed.textContent).toContain("The server could not download the new version.");
    const form = screen.getByRole("form", { name: "Connect a server" });
    fireEvent.change(within(form).getByLabelText("Directory on the server"), { target: { value: "www/site" } });
    fireEvent.submit(form);
    expect((await screen.findByRole("alert")).textContent).toBe("Enter a full path: it starts with / and may contain letters, digits, dots, hyphens, underscores and /.");
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });
});
