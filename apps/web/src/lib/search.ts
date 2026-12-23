import type { CodeSearchResponse, MatchLine } from "@tayyar/shared";
import { currentMessages } from "@/i18n/dictionaries";
import { lookup } from "./api";
import { repoApi } from "./repo";

/**
 * Code search in the browser (ADR-068): addresses, the qualifiers the
 * filters toggle, highlight segments and messages. The query language
 * itself is parsed by the API (@tayyar/shared parseCodeQuery).
 */

export const SEARCH_PATH = "/search";

/** The results page: across repositories, or inside `repo` ("namespace/slug"). */
export function searchHref(q: string, opts: { repo?: string | null; page?: number } = {}): string {
  const params = new URLSearchParams({ q });
  if (opts.repo) params.set("repo", opts.repo);
  if (opts.page && opts.page > 1) params.set("p", String(opts.page));
  return `${SEARCH_PATH}?${params.toString()}`;
}

export function searchApi(q: string, opts: { repo?: string | null; page?: number } = {}): string {
  const params = new URLSearchParams({ q, page: String(opts.page ?? 1) });
  return opts.repo ? `${repoApi(opts.repo)}/search/code?${params.toString()}` : `/api/v1/search/code?${params.toString()}`;
}

export const pathsApi = (fullName: string, ref: string) => `${repoApi(fullName)}/paths?ref=${encodeURIComponent(ref)}`;

const qualifier = (key: string) => new RegExp(`(^|\\s)${key}:("[^"]*"|\\S*)`, "gi");

/** The value of a qualifier in a query, or null. */
export function qualifierValue(q: string, key: string): string | null {
  const m = [...q.matchAll(qualifier(key))].at(-1);
  return m ? m[2]!.replace(/^"|"$/g, "") : null;
}

/** The query with `key:value` set (null removes it); one qualifier per key. */
export function withQualifier(q: string, key: string, value: string | null): string {
  const rest = q.replace(qualifier(key), " ").replace(/\s+/g, " ").trim();
  if (value === null) return rest;
  const v = /\s/.test(value) ? `"${value}"` : value;
  return `${rest} ${key}:${v}`.trim();
}

export const caseSensitive = (q: string) => qualifierValue(q, "case")?.toLowerCase() === "yes";

/** A line split at its highlight ranges, for rendering as text. */
export function segments(line: Pick<MatchLine, "text" | "ranges">): Array<{ text: string; mark: boolean }> {
  const out: Array<{ text: string; mark: boolean }> = [];
  let at = 0;
  for (const [start, end] of [...line.ranges].sort((a, b) => a[0] - b[0])) {
    if (start < at) continue;
    if (start > at) out.push({ text: line.text.slice(at, start), mark: false });
    out.push({ text: line.text.slice(start, end), mark: true });
    at = end;
  }
  if (at < line.text.length) out.push({ text: line.text.slice(at), mark: false });
  return out;
}

export function resultCount(r: Pick<CodeSearchResponse, "total" | "capped">): string {
  return currentMessages().ui.search.results(r.total, r.capped);
}

export const searchErrorMessage = (code: string) => lookup(currentMessages().errors.search, code) ?? currentMessages().errors.searchFailed;

/**
 * Go to file (ADR-068 §8): paths holding the typed characters in order, the
 * best first: a match in the file name, then a contiguous match, then the
 * shorter path.
 */
export function findFiles(paths: readonly string[], query: string, limit = 50): string[] {
  const q = query.trim().toLowerCase();
  if (q === "") return paths.slice(0, limit);
  const scored: Array<{ path: string; score: number }> = [];
  for (const path of paths) {
    const p = path.toLowerCase();
    let at = 0;
    for (const c of q) {
      at = p.indexOf(c, at);
      if (at < 0) break;
      at++;
    }
    if (at < 0) continue;
    const name = p.slice(p.lastIndexOf("/") + 1);
    const score = (name.includes(q) ? 0 : p.includes(q) ? 1 : 2) * 10_000 + path.length;
    scored.push({ path, score });
  }
  return scored
    .sort((a, b) => a.score - b.score || a.path.localeCompare(b.path))
    .slice(0, limit)
    .map((s) => s.path);
}
