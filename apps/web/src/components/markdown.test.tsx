import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown } from "./markdown";

afterEach(cleanup);

/** Payloads from the API fixture (test/helpers/git-fixture.ts XSS) plus Markdown-only vectors. */
// Separate blocks: a raw HTML block runs until the next blank line (CommonMark).
const PAYLOAD = [
  "# Fixture",
  '<script>alert("readme")</script>',
  "<img src=x onerror=alert(1)>",
  '<a href="javascript:alert(2)">raw link</a>',
  '<iframe src="https://evil.example"></iframe>',
  "[click](javascript:alert(1))",
  "[vb](vbscript:msgbox(1))",
  "![svg](data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=)",
  "![logo](docs/logo.png)",
  "[doc](docs/README)",
  "[ext](https://example.com)",
  "| a | b |\n|---|---|\n| 1 | 2 |",
].join("\n\n");

describe("Markdown (README rendering)", () => {
  it("renders no script, handler, frame or dangerous URL", () => {
    const { container } = render(<Markdown>{PAYLOAD}</Markdown>);
    expect(container.querySelector("script, iframe, object, embed, style")).toBeNull();
    for (const el of container.querySelectorAll("*")) {
      for (const attr of el.attributes) {
        expect(attr.name.startsWith("on")).toBe(false);
        expect(attr.value).not.toMatch(/^\s*(javascript|vbscript|data):/i);
      }
    }
    expect(container.innerHTML).not.toContain("alert(");
    // GFM still works.
    expect(container.querySelector("h1")?.textContent).toBe("Fixture");
    expect(container.querySelectorAll("table td")).toHaveLength(2);
  });

  it("maps relative links and images through the resolver; external links get rel", () => {
    const { container } = render(
      <Markdown resolve={(url, kind) => (url.startsWith("http") ? null : `/${kind}/${url}`)}>{PAYLOAD}</Markdown>,
    );
    expect(container.querySelector('img[alt="logo"]')?.getAttribute("src")).toBe("/image/docs/logo.png");
    const doc = [...container.querySelectorAll("a")].find((a) => a.textContent === "doc");
    expect(doc?.getAttribute("href")).toBe("/link/docs/README");
    const ext = [...container.querySelectorAll("a")].find((a) => a.textContent === "ext");
    expect(ext?.getAttribute("href")).toBe("https://example.com");
    expect(ext?.getAttribute("rel")).toBe("noopener noreferrer nofollow");
  });

  it("links #N to the repository's issue page, not inside code, links, words or entities", () => {
    const md = "Fixes #12 and (#3). `#4` [#5](https://example.com) a#6 &#7; ##8 #0\n\n```\n#9\n```";
    const { container } = render(<Markdown refs="ekip/odeme">{md}</Markdown>);
    const links = [...container.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]);
    expect(links).toEqual([
      ["#12", "/ekip/odeme/issues/12"],
      ["#3", "/ekip/odeme/issues/3"],
      ["#5", "https://example.com"],
    ]);
    expect(container.textContent).toContain("Fixes #12 and (#3).");
    expect(container.querySelector("code")?.textContent).toBe("#4");
  });

  it("leaves #N as text without a repository", () => {
    const { container } = render(<Markdown>{"see #12"}</Markdown>);
    expect(container.querySelector("a")).toBeNull();
  });

  it("links @name only for names the server confirmed, only in text (ADR-070 §8)", () => {
    const text = [
      "@Ayse-K ve @mehmet, @yok-boyle bakar mi? e-posta: ayse-k@firma.com",
      "`@ayse-k` ve [@ayse-k](https://example.com) #3",
      "```",
      "@ayse-k",
      "```",
    ].join("\n\n");
    const { container } = render(
      <Markdown refs="ekip/repo" mentions={["ayse-k", "mehmet"]}>
        {text}
      </Markdown>,
    );
    const links = [...container.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]);
    expect(links).toEqual([
      ["@Ayse-K", "/ayse-k"],
      ["@mehmet", "/mehmet"],
      // GFM's own e-mail autolink, not a mention
      ["ayse-k@firma.com", "mailto:ayse-k@firma.com"],
      ["@ayse-k", "https://example.com"],
      ["#3", "/ekip/repo/issues/3"],
    ]);
    expect(container.querySelector("code")?.textContent).toBe("@ayse-k");
    expect(container.textContent).toContain("@yok-boyle");
  });

  it("a name list cannot inject markup or URLs", () => {
    const evil = ['javascript:alert(1)', '"><img src=x onerror=alert(1)>', "../../admin"];
    const { container } = render(<Markdown mentions={evil}>{`@javascript ${evil.map((e) => `@${e}`).join(" ")} <b>@x</b>`}</Markdown>);
    expect(container.querySelector("a, img, b, script")).toBeNull();
    expect(container.innerHTML).not.toContain("onerror=");
  });
});
