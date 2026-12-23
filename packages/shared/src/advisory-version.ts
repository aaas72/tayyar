/**
 * Dependency versions and OSV ranges (ADR-074 §1, §3, §6): SemVer for npm,
 * PEP 440 for PyPI, whether a version is affected by an advisory and what
 * fixes it, and how severe the advisory is. No dependency: the API matches
 * with it, the web shows the same words.
 */

export type Ecosystem = 'npm' | 'PyPI';
export const ECOSYSTEMS: readonly Ecosystem[] = ['npm', 'PyPI'];

/** Compares two strings of digits as numbers, without a size limit. */
function compareDigits(a: string, b: string): number {
  const x = a.replace(/^0+(?=\d)/, '');
  const y = b.replace(/^0+(?=\d)/, '');
  if (x.length !== y.length) return x.length < y.length ? -1 : 1;
  return x < y ? -1 : x > y ? 1 : 0;
}

// ---------------------------------------------------------------- SemVer 2.0

interface SemVer {
  core: [string, string, string];
  pre: string[];
}

const SEMVER = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function parseSemver(v: string): SemVer | null {
  const m = SEMVER.exec(v.trim());
  if (!m) return null;
  return { core: [m[1]!, m[2]!, m[3]!], pre: m[4] ? m[4].split('.') : [] };
}

function comparePre(a: string[], b: string[]): number {
  // a release is above its pre-releases
  if (a.length === 0 || b.length === 0) return a.length === b.length ? 0 : a.length === 0 ? 1 : -1;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i];
    const y = b[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) {
      const c = compareDigits(x, y);
      if (c !== 0) return c;
    } else if (xn !== yn) return xn ? -1 : 1;
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** SemVer order; null when either is not a SemVer version. Build metadata is ignored. */
export function compareSemverText(a: string, b: string): number | null {
  const x = parseSemver(a);
  const y = parseSemver(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) {
    const c = compareDigits(x.core[i]!, y.core[i]!);
    if (c !== 0) return c;
  }
  return comparePre(x.pre, y.pre);
}

// ---------------------------------------------------------------- PEP 440

const PEP440 =
  /^v?(?:(\d+)!)?(\d+(?:\.\d+)*)(?:[-_.]?(a|b|c|rc|alpha|beta|pre|preview)[-_.]?(\d+)?)?(?:-(\d+)|[-_.]?(post|rev|r)[-_.]?(\d+)?)?(?:[-_.]?(dev)[-_.]?(\d+)?)?(?:\+([a-z0-9]+(?:[-_.][a-z0-9]+)*))?$/;

const PRE_RANK: Record<string, number> = { a: 0, alpha: 0, b: 1, beta: 1, c: 2, rc: 2, pre: 2, preview: 2 };

/** One part of the sort key: -1 = below everything, 1 = above everything, else a value. */
type Bound = { kind: -1 | 1 } | { kind: 0; n: string; rank?: number };

interface Pep440 {
  epoch: string;
  release: string[];
  pre: Bound;
  post: Bound;
  dev: Bound;
  local: string[] | null;
}

function parsePep440(v: string): Pep440 | null {
  const m = PEP440.exec(v.trim().toLowerCase());
  if (!m) return null;
  const release = m[2]!.split('.');
  while (release.length > 1 && /^0+$/.test(release.at(-1)!)) release.pop();
  const hasPre = m[3] !== undefined;
  const hasPost = m[5] !== undefined || m[6] !== undefined;
  const hasDev = m[8] !== undefined;
  // packaging's _cmpkey: a dev release with no pre or post sorts before every pre-release
  const pre: Bound = hasPre ? { kind: 0, rank: PRE_RANK[m[3]!]!, n: m[4] ?? '0' } : !hasPost && hasDev ? { kind: -1 } : { kind: 1 };
  const post: Bound = hasPost ? { kind: 0, n: m[5] ?? m[7] ?? '0' } : { kind: -1 };
  const dev: Bound = hasDev ? { kind: 0, n: m[9] ?? '0' } : { kind: 1 };
  return { epoch: m[1] ?? '0', release, pre, post, dev, local: m[10] ? m[10].split(/[-_.]/) : null };
}

function compareBound(a: Bound, b: Bound): number {
  if (a.kind !== 0 || b.kind !== 0) return a.kind === b.kind ? 0 : a.kind < b.kind ? -1 : 1;
  if ((a.rank ?? 0) !== (b.rank ?? 0)) return (a.rank ?? 0) < (b.rank ?? 0) ? -1 : 1;
  return compareDigits(a.n, b.n);
}

function compareLocal(a: string[] | null, b: string[] | null): number {
  if (!a || !b) return a === b ? 0 : a ? 1 : -1;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i];
    const y = b[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    // numbers sort above strings in local versions
    if (xn !== yn) return xn ? 1 : -1;
    const c = xn ? compareDigits(x, y) : x < y ? -1 : x > y ? 1 : 0;
    if (c !== 0) return c;
  }
  return 0;
}

/** PEP 440 order; null when either is not a PEP 440 version. */
export function comparePep440(a: string, b: string): number | null {
  const x = parsePep440(a);
  const y = parsePep440(b);
  if (!x || !y) return null;
  let c = compareDigits(x.epoch, y.epoch);
  if (c !== 0) return c;
  for (let i = 0; i < Math.max(x.release.length, y.release.length); i++) {
    c = compareDigits(x.release[i] ?? '0', y.release[i] ?? '0');
    if (c !== 0) return c;
  }
  return compareBound(x.pre, y.pre) || compareBound(x.post, y.post) || compareBound(x.dev, y.dev) || compareLocal(x.local, y.local);
}

export function compareVersions(ecosystem: Ecosystem, a: string, b: string): number | null {
  return ecosystem === 'npm' ? compareSemverText(a, b) : comparePep440(a, b);
}

/** PyPI names are compared normalized (PEP 503); npm names as they are. */
export function normalizePackageName(ecosystem: Ecosystem, name: string): string {
  return ecosystem === 'PyPI' ? name.trim().toLowerCase().replace(/[-_.]+/g, '-') : name.trim();
}

// ---------------------------------------------------------------- OSV ranges

export type OsvEvent = { introduced: string } | { fixed: string } | { last_affected: string } | { limit: string };
export interface OsvRange {
  type: 'SEMVER' | 'ECOSYSTEM' | 'GIT';
  events: OsvEvent[];
}
/** The part of an OSV `affected` entry the match needs. */
export interface AffectedPackage {
  ranges: OsvRange[];
  versions: string[];
}

const valueOf = (e: OsvEvent): string => ('introduced' in e ? e.introduced : 'fixed' in e ? e.fixed : 'last_affected' in e ? e.last_affected : e.limit);

/**
 * Whether a version is affected (OSV schema, "evaluation"): listed in
 * `versions`, or inside a SEMVER/ECOSYSTEM range: events in version order,
 * `introduced` opens, `fixed` closes at it, `last_affected` closes after
 * it, `limit` bounds the range. A version that cannot be compared is not
 * affected by a range (no guessing). GIT ranges are ignored.
 */
export function isAffected(ecosystem: Ecosystem, version: string, pkg: AffectedPackage): boolean {
  if (pkg.versions.some((v) => v === version || compareVersions(ecosystem, v, version) === 0)) return true;
  return pkg.ranges.some((r) => r.type !== 'GIT' && inRange(ecosystem, version, r.events));
}

function inRange(ecosystem: Ecosystem, version: string, events: OsvEvent[]): boolean {
  const cmp = (a: string, b: string): number | null => (a === '0' ? (b === '0' ? 0 : -1) : b === '0' ? 1 : compareVersions(ecosystem, a, b));
  if (compareVersions(ecosystem, version, version) === null) return false;
  const limits = events.filter((e) => 'limit' in e).map(valueOf);
  if (limits.some((l) => l !== '*' && (cmp(version, l) ?? 0) >= 0)) return false;
  const sorted = events.filter((e) => !('limit' in e) && cmp(valueOf(e), valueOf(e)) !== null);
  sorted.sort((a, b) => cmp(valueOf(a), valueOf(b)) ?? 0);
  let affected = false;
  for (const e of sorted) {
    const c = cmp(version, valueOf(e))!;
    if ('introduced' in e && c >= 0) affected = true;
    else if ('fixed' in e && c >= 0) affected = false;
    else if ('last_affected' in e && c > 0) affected = false;
  }
  return affected;
}

/** The lowest `fixed` above the version in the ranges that affect it; null = no fix known. */
export function fixedVersion(ecosystem: Ecosystem, version: string, pkg: AffectedPackage): string | null {
  let best: string | null = null;
  for (const r of pkg.ranges) {
    if (r.type === 'GIT' || !inRange(ecosystem, version, r.events)) continue;
    for (const e of r.events) {
      if (!('fixed' in e) || (compareVersions(ecosystem, e.fixed, version) ?? -1) <= 0) continue;
      if (best === null || (compareVersions(ecosystem, e.fixed, best) ?? 1) < 0) best = e.fixed;
    }
  }
  return best;
}

// ---------------------------------------------------------------- severity

export type AdvisorySeverity = 'critical' | 'high' | 'moderate' | 'low' | 'unknown';
export const ADVISORY_SEVERITIES: readonly AdvisorySeverity[] = ['critical', 'high', 'moderate', 'low', 'unknown'];

const CVSS3: Record<string, Record<string, number>> = {
  AV: { N: 0.85, A: 0.62, L: 0.55, P: 0.2 },
  AC: { L: 0.77, H: 0.44 },
  UI: { N: 0.85, R: 0.62 },
  C: { H: 0.56, L: 0.22, N: 0 },
  I: { H: 0.56, L: 0.22, N: 0 },
  A: { H: 0.56, L: 0.22, N: 0 },
};

/** CVSS 3.1 "Roundup": the smallest number with one decimal that is not below the input. */
function roundUp(x: number): number {
  const i = Math.round(x * 100000);
  return i % 10000 === 0 ? i / 100000 : (Math.floor(i / 10000) + 1) / 10;
}

/** CVSS 3.0/3.1 base score of a vector; null when it is not one. */
export function cvss3BaseScore(vector: string): number | null {
  const parts = vector.trim().split('/');
  if (!/^CVSS:3\.[01]$/.test(parts[0] ?? '')) return null;
  const m = new Map<string, string>();
  for (const p of parts.slice(1)) {
    const [k, v] = p.split(':');
    if (k && v) m.set(k, v);
  }
  const scope = m.get('S');
  const pr = m.get('PR');
  if ((scope !== 'U' && scope !== 'C') || !pr) return null;
  const get = (k: string): number | undefined => CVSS3[k]?.[m.get(k) ?? ''];
  const [av, ac, ui, c, i, a] = ['AV', 'AC', 'UI', 'C', 'I', 'A'].map(get);
  const prv = ({ N: 0.85, L: scope === 'C' ? 0.68 : 0.62, H: scope === 'C' ? 0.5 : 0.27 } as Record<string, number>)[pr];
  if ([av, ac, ui, c, i, a, prv].some((x) => x === undefined)) return null;
  const iss = 1 - (1 - c!) * (1 - i!) * (1 - a!);
  const impact = scope === 'U' ? 6.42 * iss : 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15;
  if (impact <= 0) return 0;
  const exploitability = 8.22 * av! * ac! * prv! * ui!;
  return scope === 'U' ? roundUp(Math.min(impact + exploitability, 10)) : roundUp(Math.min(1.08 * (impact + exploitability), 10));
}

/** The part of an OSV record the severity needs. */
export interface OsvSeverityInput {
  id: string;
  severity?: { type: string; score: string }[];
  database_specific?: { severity?: unknown };
}

/** ADR-074 §6: the GHSA rating, else the CVSS v3 score, else unknown; malicious packages are critical. */
export function severityOf(osv: OsvSeverityInput): AdvisorySeverity {
  if (osv.id.startsWith('MAL-')) return 'critical';
  const rated = typeof osv.database_specific?.severity === 'string' ? osv.database_specific.severity.toLowerCase() : '';
  if (rated === 'critical' || rated === 'high' || rated === 'moderate' || rated === 'low') return rated;
  if (rated === 'medium') return 'moderate';
  for (const s of osv.severity ?? []) {
    if (s.type !== 'CVSS_V3') continue;
    const score = cvss3BaseScore(s.score);
    if (score === null) continue;
    return score >= 9 ? 'critical' : score >= 7 ? 'high' : score >= 4 ? 'moderate' : 'low';
  }
  return 'unknown';
}
