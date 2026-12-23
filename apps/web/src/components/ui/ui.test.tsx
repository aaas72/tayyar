import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import Link from "next/link";
import { afterEach, describe, expect, it } from "vitest";
import { PlusIcon } from "@/components/icons";
import { Alert, Avatar, Breadcrumb, DangerZone, IconButton, initials, Label, Menu, menuItemClass, Pagination, relativeTime, RelativeTime, StateLabel, UnderlineNav } from "./index";
import { placeMenuPanel } from "./menu";

afterEach(cleanup);

/** Design system components (ADR-041 §6, §7): names, keyboard and menu behaviour. */
describe("Menu", () => {
  const renderMenu = () =>
    render(
      <>
        <button type="button">dışarı</button>
        <Menu label="Oluştur" summary={<PlusIcon />}>
          <Link href="/repos/new" className={menuItemClass}>
            Yeni repo
          </Link>
          <button type="button" className={menuItemClass}>
            Çıkış
          </button>
        </Menu>
      </>,
    );
  const details = () => screen.getByText("", { selector: "details" }) as HTMLDetailsElement;

  it("has an accessible name on the toggle and starts closed", () => {
    renderMenu();
    const summary = screen.getByLabelText("Oluştur");
    expect(summary.tagName).toBe("SUMMARY");
    expect(summary.getAttribute("title")).toBe("Oluştur");
    expect(details().open).toBe(false);
  });

  it("closes on Escape and returns focus to the toggle", () => {
    renderMenu();
    details().open = true;
    const item = screen.getByRole("link", { name: "Yeni repo", hidden: true });
    item.focus();
    fireEvent.keyDown(item, { key: "Escape" });
    expect(details().open).toBe(false);
    expect(document.activeElement).toBe(screen.getByLabelText("Oluştur"));
  });

  it("ignores other keys", () => {
    renderMenu();
    details().open = true;
    fireEvent.keyDown(screen.getByLabelText("Oluştur"), { key: "ArrowDown" });
    expect(details().open).toBe(true);
  });

  it("closes on a click outside but not on a click inside the panel", () => {
    renderMenu();
    details().open = true;
    fireEvent.click(screen.getByText("", { selector: "details > div" }));
    expect(details().open).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "dışarı" }));
    expect(details().open).toBe(false);
  });

  it("closes after an item is chosen", () => {
    renderMenu();
    details().open = true;
    fireEvent.click(screen.getByRole("button", { name: "Çıkış", hidden: true }));
    expect(details().open).toBe(false);
  });

  it("is placed against the viewport when opened and loses that placement when closed", () => {
    renderMenu();
    const panel = screen.getByText("", { selector: "details > div" });
    details().open = true;
    fireEvent(details(), new Event("toggle"));
    expect(panel.style.position).toBe("fixed");
    details().open = false;
    fireEvent(details(), new Event("toggle"));
    expect(panel.getAttribute("style")).toBeNull();
  });
});

/** A table row's "⋯" menu must not be cut off by the table's scroll box. */
describe("placeMenuPanel", () => {
  const panel = (width: number, height: number) => {
    const el = document.createElement("div");
    Object.defineProperty(el, "offsetWidth", { value: width });
    Object.defineProperty(el, "scrollHeight", { value: height });
    return el;
  };
  const toggle = (top: number, left: number) => new DOMRect(left, top, 32, 32);
  const view = (w: number, h: number) => {
    Object.defineProperty(document.documentElement, "clientWidth", { value: w, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: h, configurable: true });
  };

  it("opens below, right-aligned to the toggle, when there is room", () => {
    view(1200, 800);
    const p = panel(224, 300);
    placeMenuPanel(p, toggle(100, 900), "right");
    expect(p.style.position).toBe("fixed");
    expect(p.style.top).toBe("138px"); // 100 + 32 + 6
    expect(p.style.left).toBe("708px"); // 932 - 224
    expect(p.style.overflowY).toBe("");
  });

  it("opens upwards near the bottom of the window", () => {
    view(1200, 800);
    const p = panel(224, 300);
    placeMenuPanel(p, toggle(700, 900), "right");
    expect(p.style.top).toBe("394px"); // 700 - 6 - 300
  });

  it("stays inside the window on the sides", () => {
    view(400, 800);
    const p = panel(224, 100);
    placeMenuPanel(p, toggle(100, 10), "right");
    expect(p.style.left).toBe("8px");
    placeMenuPanel(p, toggle(100, 300), "left");
    expect(p.style.left).toBe("168px"); // 400 - 224 - 8
  });

  it("scrolls when neither side has room for all of it", () => {
    view(1200, 500);
    const p = panel(224, 600);
    placeMenuPanel(p, toggle(100, 900), "right");
    expect(p.style.top).toBe("138px");
    expect(p.style.maxHeight).toBe("354px"); // 500 - 132 - 6 - 8
    expect(p.style.overflowY).toBe("auto");
  });
});

describe("IconButton", () => {
  it("is named by its label (aria-label and tooltip)", () => {
    render(<IconButton label="Kopyala" icon={<PlusIcon />} />);
    const button = screen.getByRole("button", { name: "Kopyala" });
    expect(button.getAttribute("title")).toBe("Kopyala");
    expect(button.getAttribute("type")).toBeNull();
  });

  it("icons are hidden from assistive technology", () => {
    const { container } = render(<PlusIcon />);
    expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });
});

describe("Alert", () => {
  it("announces errors assertively and the rest politely", () => {
    render(
      <>
        <Alert>hata</Alert>
        <Alert kind="success">tamam</Alert>
        <Alert kind="warning">dikkat</Alert>
        <Alert kind="info">bilgi</Alert>
      </>,
    );
    expect(screen.getByRole("alert").textContent).toBe("hata");
    expect(screen.getAllByRole("status").map((s) => s.textContent)).toEqual(["tamam", "dikkat", "bilgi"]);
  });
});

describe("navigation", () => {
  const items = [
    { key: "code", href: "/a/b", label: "Kod" },
    { key: "commits", href: "/a/b/commits", label: "Commit'ler" },
  ];

  it("UnderlineNav marks only the active tab as the current page", () => {
    render(<UnderlineNav label="Repo" items={items} active="commits" />);
    const nav = screen.getByRole("navigation", { name: "Repo" });
    expect(nav).toBeTruthy();
    expect(screen.getByRole("link", { name: "Commit'ler" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Kod" }).getAttribute("aria-current")).toBeNull();
  });


  it("Breadcrumb links every part but the last, which is the current page", () => {
    render(<Breadcrumb parts={[{ label: "ayse", href: "/ayse" }, { label: "demo", href: "/ayse/demo" }, { label: "src" }]} />);
    expect(screen.getAllByRole("link").map((a) => a.textContent)).toEqual(["ayse", "demo"]);
    expect(screen.getByText("src").getAttribute("aria-current")).toBe("page");
  });

  it("Pagination disables the ends and reports the chosen page", () => {
    const chosen: number[] = [];
    const { rerender } = render(<Pagination page={1} pages={3} onPage={(p) => chosen.push(p)} />);
    expect((screen.getByRole("button", { name: "Önceki" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Sonraki" }));
    rerender(<Pagination page={3} pages={3} onPage={(p) => chosen.push(p)} />);
    expect((screen.getByRole("button", { name: "Sonraki" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Önceki" }));
    expect(chosen).toEqual([2, 2]);
  });

  it("Pagination renders nothing for a single page", () => {
    const { container } = render(<Pagination page={1} pages={1} onPage={() => undefined} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("labels and avatars", () => {
  it("StateLabel names each pull request state", () => {
    render(
      <>
        <StateLabel state="open" />
        <StateLabel state="draft" />
        <StateLabel state="closed" />
        <StateLabel state="merged" />
      </>,
    );
    for (const text of ["Açık", "Taslak", "Kapalı", "Merge edildi"]) expect(screen.getByText(text)).toBeTruthy();
  });

  it("Label renders its text", () => {
    render(<Label tone="accent">varsayılan</Label>);
    expect(screen.getByText("varsayılan")).toBeTruthy();
  });

  it("initials take two words or the first two letters, Turkish upper case", () => {
    expect(initials("Ayşe Yılmaz")).toBe("AY");
    expect(initials("ui-admin")).toBe("UA");
    expect(initials("ibrahim")).toBe("İB");
    expect(initials("  ")).toBe("?");
  });

  it("Avatar is decorative and uses no inline style", () => {
    const { container } = render(<Avatar name="Ayşe Yılmaz" />);
    const el = container.firstElementChild!;
    expect(el.getAttribute("aria-hidden")).toBe("true");
    expect(el.getAttribute("style")).toBeNull();
    expect(el.textContent).toBe("AY");
  });
});

describe("relative time", () => {
  const now = Date.parse("2026-12-06T12:00:00Z");
  it.each([
    ["2026-12-06T11:59:30Z", "az önce"],
    ["2026-12-06T11:55:00Z", "5 dakika önce"],
    ["2026-12-06T09:00:00Z", "3 saat önce"],
    ["2026-12-05T12:00:00Z", "dün"],
    ["2026-11-20T12:00:00Z", "2 hafta önce"],
    ["2025-12-01T12:00:00Z", "geçen yıl"],
  ])("%s → %s", (iso, text) => {
    expect(relativeTime(iso, now)).toBe(text);
  });

  it("keeps the exact value machine-readable", () => {
    render(<RelativeTime value="2026-12-05T12:00:00Z" now={now} />);
    const time = screen.getByText("dün");
    expect(time.tagName).toBe("TIME");
    expect(time.getAttribute("datetime")).toBe("2026-12-05T12:00:00Z");
    expect(time.getAttribute("title")).toMatch(/2026/);
  });
});

/** ADR-062: rare destructive actions start closed and open when the URL points at them. */
describe("DangerZone", () => {
  it("is closed by default and opens for its hash", () => {
    const { container, unmount } = render(
      <DangerZone id="tehlikeli-bolge">
        <button type="button">Sil</button>
      </DangerZone>,
    );
    expect((container.querySelector("details") as HTMLDetailsElement).open).toBe(false);
    expect(screen.getByText("Tehlikeli işlemler")).toBeTruthy();
    unmount();
    window.location.hash = "#tehlikeli-bolge";
    const again = render(
      <DangerZone id="tehlikeli-bolge">
        <button type="button">Sil</button>
      </DangerZone>,
    );
    expect((again.container.querySelector("details") as HTMLDetailsElement).open).toBe(true);
    window.location.hash = "";
  });
});
