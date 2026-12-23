import { LOCALE_TAGS, RAW_PREFIX, REPO_PATHS } from "@tayyar/shared";
import { currentLocale } from "@/i18n/dictionaries";

/**
 * URLs of the repository pages. Every ref and path segment is encoded on its
 * own; "/" stays a separator, so refs like feature/x and odd file names
 * ("ü ş.txt", "#a", "%41") survive the round trip.
 */
const encodePath = (value: string) => value.split("/").filter(Boolean).map(encodeURIComponent).join("/");
const tail = (...parts: string[]) => parts.map(encodePath).filter(Boolean).join("/");

export const repoHref = (fullName: string) => `/${fullName}`;
export const treeHref = (fullName: string, ref: string, path = "") => `/${fullName}/tree/${tail(ref, path)}`;
export const blobHref = (fullName: string, ref: string, path: string) => `/${fullName}/blob/${tail(ref, path)}`;
export const blameHref = (fullName: string, ref: string, path: string) => `/${fullName}/blame/${tail(ref, path)}`;
export const rawHref = (fullName: string, ref: string, path: string) => `${RAW_PREFIX}/${fullName}/${tail(ref, path)}`;
export const repoApi = (fullName: string) => `${REPO_PATHS.repos}/${fullName}`;
export const commitsHref = (fullName: string, ref?: string, path = "") =>
  `/${fullName}/commits${ref ? `/${tail(ref)}` : ""}${path ? `?${new URLSearchParams({ path })}` : ""}`;
export const commitHref = (fullName: string, oid: string) => `/${fullName}/commit/${oid}`;
export const branchesHref = (fullName: string) => `/${fullName}/branches`;
/** "..." cannot occur in a ref name ("..": git-check-ref-format), so base...head splits unambiguously. */
export const compareHref = (fullName: string, base?: string, head?: string) =>
  `/${fullName}/compare${base && head ? `/${encodePath(base)}...${encodePath(head)}` : ""}`;

/** Catch-all segments of /compare/<base>...<head> → the two refs, or null. */
export function parseCompareSpec(segments: readonly string[] | string | undefined): { base: string; head: string } | null {
  const decoded = decodeSegments(segments);
  if (!decoded || decoded.length === 0) return null;
  const parts = decoded.join("/").split("...");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return { base: parts[0], head: parts[1] };
}

export const shortOid = (oid: string) => oid.slice(0, 7);
export const formatDate = (iso: string) => new Date(iso).toLocaleString(LOCALE_TAGS[currentLocale()]);

/** Next.js hands catch-all segments over percent-encoded (canonical form): decode each once. */
export function decodeSegments(segments: readonly string[] | string | undefined): string[] | null {
  const list = segments === undefined ? [] : Array.isArray(segments) ? segments : [segments];
  try {
    return list.map((s) => decodeURIComponent(s));
  } catch {
    return null;
  }
}

/** Directory of a repository path ("" for the root). */
export const dirName = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/**
 * Resolves a relative link of a README against its directory. Absolute URLs
 * (with a scheme) and anchors return null: the caller decides what to do.
 * ".." never climbs above the repository root.
 */
export function resolveRepoPath(baseDir: string, target: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//") || target.startsWith("#")) return null;
  const clean = target.split(/[?#]/)[0] ?? "";
  if (!clean) return null;
  const parts = clean.startsWith("/") ? [] : baseDir.split("/").filter(Boolean);
  for (const part of clean.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  try {
    return parts.map((p) => decodeURIComponent(p)).join("/");
  } catch {
    return null;
  }
}

export function formatBytes(size: number | null): string {
  if (size === null) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 ** 3) return `${(size / 1024 / 1024).toFixed(1)} MB`;
  if (size < 1024 ** 4) return `${(size / 1024 ** 3).toFixed(1)} GB`;
  return `${(size / 1024 ** 4).toFixed(1)} TB`;
}
