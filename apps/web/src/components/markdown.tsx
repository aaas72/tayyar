import { MENTION_PATTERN } from "@tayyar/shared";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";

/** The mdast parts the reference plugin touches (no @types/mdast dependency). */
type MdNode = { type: string; value?: string; url?: string; children?: MdNode[] };

/** `#12` → link to the issue page, which forwards a pull request number to its page (ADR-058 §6). */
const REF = /(^|[^\p{L}\p{N}_&/#])#([1-9]\d{0,9})(?![\p{L}\p{N}_])/gu;

/** A piece of a text node that becomes a link. */
type Hit = { start: number; end: number; url: string; text: string };

/** Links found in a text: `#N` (when `refs` is set) and `@name` for names the server confirmed. */
function hitsIn(value: string, refs: string | undefined, mentions: ReadonlySet<string>): Hit[] {
  const hits: Hit[] = [];
  if (refs && value.includes("#")) {
    for (const m of value.matchAll(REF)) {
      const start = m.index + m[1]!.length;
      hits.push({ start, end: start + m[2]!.length + 1, url: `/${refs}/issues/${m[2]}`, text: `#${m[2]}` });
    }
  }
  if (mentions.size > 0 && value.includes("@")) {
    for (const m of value.matchAll(MENTION_PATTERN)) {
      const name = m[1]!.toLowerCase();
      // only existing users (ADR-070 §8); the URL is built from the checked lower-case name
      if (mentions.has(name)) hits.push({ start: m.index, end: m.index + m[0].length, url: `/${name}`, text: m[0] });
    }
  }
  return hits.sort((a, b) => a.start - b.start);
}

function linkText(node: MdNode, refs: string | undefined, mentions: ReadonlySet<string>): void {
  if (!node.children || node.type === "link" || node.type === "linkReference") return;
  const out: MdNode[] = [];
  for (const child of node.children) {
    const hits = child.type === "text" && child.value ? hitsIn(child.value, refs, mentions) : [];
    if (hits.length === 0) {
      linkText(child, refs, mentions);
      out.push(child);
      continue;
    }
    const value = child.value!;
    let last = 0;
    for (const h of hits) {
      if (h.start < last) continue;
      if (h.start > last) out.push({ type: "text", value: value.slice(last, h.start) });
      out.push({ type: "link", url: h.url, children: [{ type: "text", value: h.text }] });
      last = h.end;
    }
    if (last < value.length) out.push({ type: "text", value: value.slice(last) });
  }
  node.children = out;
}

const textLinks = (refs: string | undefined, mentions: ReadonlySet<string>) => () => (tree: MdNode) => linkText(tree, refs, mentions);

/**
 * README rendering (SECURITY §7, ADR-020). Raw HTML in the Markdown is not
 * parsed (no rehype-raw); rehype-sanitize (GitHub schema) then removes
 * anything unsafe that Markdown itself could produce, and the default URL
 * transform drops javascript:, vbscript: and data: links. No
 * dangerouslySetInnerHTML anywhere.
 *
 * `resolve` maps relative links and images to repository URLs; external
 * images are still blocked by the page CSP (img-src 'self'). `refs` (the
 * repository's "namespace/repo") turns `#N` outside code and links into
 * links to that repository's issue or pull request N. `mentions` (from the
 * API: names in this text that belong to existing users, ADR-070 §8) turns
 * those `@name`s outside code and links into links to the user's page;
 * any other `@word` stays text.
 */
export function Markdown({
  children,
  resolve,
  refs,
  mentions,
}: {
  children: string;
  resolve?: (url: string, kind: "link" | "image") => string | null;
  refs?: string;
  mentions?: readonly string[];
}) {
  const known = new Set(mentions ?? []);
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={refs || known.size > 0 ? [remarkGfm, textLinks(refs, known)] : [remarkGfm]}
        rehypePlugins={[rehypeSanitize]}
        urlTransform={(url, key) => {
          const safe = defaultUrlTransform(url);
          if (!safe || !resolve) return safe;
          return resolve(safe, key === "src" ? "image" : "link") ?? safe;
        }}
        components={{
          a: ({ href, children, title }) => (
            <a href={href} title={title} rel="noopener noreferrer nofollow">
              {children}
            </a>
          ),
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
