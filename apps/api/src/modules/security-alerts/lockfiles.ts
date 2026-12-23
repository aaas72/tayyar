/**
 * Lock files (ADR-074 §3): the exact package versions a repository
 * installs. Line based, no YAML/TOML/semver library: input comes from any
 * pusher, so every parser is linear, keeps no more than LOCKFILE_MAX_PACKAGES
 * and reports a broken file instead of throwing.
 */
import { compareVersions, normalizePackageName, type Ecosystem } from '@tayyar/shared';

export const LOCKFILE_MAX_BYTES = 20 * 1024 * 1024;
export const LOCKFILE_MAX_PACKAGES = 50_000;

export type LockfileKind = 'package-lock' | 'pnpm-lock' | 'yarn-lock' | 'requirements' | 'poetry-lock';

export interface Dependency {
  ecosystem: Ecosystem;
  name: string;
  version: string;
}

export interface ParsedLockfile {
  packages: Dependency[];
  /** why the file could not be read; null = read (possibly with nothing in it) */
  error: 'invalid' | 'too_many_packages' | null;
}

/** Which parser reads a file, from its name; null = not a lock file. */
export function lockfileKind(path: string): LockfileKind | null {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (name === 'package-lock.json' || name === 'npm-shrinkwrap.json') return 'package-lock';
  if (name === 'pnpm-lock.yaml') return 'pnpm-lock';
  if (name === 'yarn.lock') return 'yarn-lock';
  if (name === 'poetry.lock') return 'poetry-lock';
  if (/^requirements(?:[-_.][\w.-]+)?\.txt$/.test(name)) return 'requirements';
  return null;
}

export const ecosystemOf = (kind: LockfileKind): Ecosystem => (kind === 'requirements' || kind === 'poetry-lock' ? 'PyPI' : 'npm');

/** Collects unique name@version pairs; false once the limit is passed. */
class Collector {
  readonly seen = new Map<string, Dependency>();
  constructor(private readonly ecosystem: Ecosystem) {}
  add(rawName: string, version: string): boolean {
    const name = normalizePackageName(this.ecosystem, rawName);
    // only exact versions (no ranges, URLs, git or local paths)
    if (!name || name.length > 214 || version.length > 128 || compareVersions(this.ecosystem, version, version) === null) return true;
    this.seen.set(`${name}\0${version}`, { ecosystem: this.ecosystem, name, version });
    return this.seen.size <= LOCKFILE_MAX_PACKAGES;
  }
  result(): ParsedLockfile {
    if (this.seen.size > LOCKFILE_MAX_PACKAGES) return { packages: [], error: 'too_many_packages' };
    return { packages: [...this.seen.values()], error: null };
  }
}

export function parseLockfile(kind: LockfileKind, text: string): ParsedLockfile {
  try {
    switch (kind) {
      case 'package-lock':
        return packageLock(text);
      case 'pnpm-lock':
        return pnpmLock(text);
      case 'yarn-lock':
        return yarnLock(text);
      case 'requirements':
        return requirements(text);
      case 'poetry-lock':
        return poetryLock(text);
    }
  } catch {
    return { packages: [], error: 'invalid' };
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const unquote = (s: string): string => s.trim().replace(/^(["'])(.*)\1$/, '$2');

/** `npm:real@1.2.3` (an alias) → real and its version; else the name as given. */
function npmAlias(name: string, version: string): [string, string] {
  if (!version.startsWith('npm:')) return [name, version];
  const spec = version.slice(4);
  const at = spec.lastIndexOf('@');
  return at > 0 ? [spec.slice(0, at), spec.slice(at + 1)] : [name, version];
}

/** package-lock.json / npm-shrinkwrap.json, v1 (`dependencies`) and v2–v3 (`packages`). */
function packageLock(text: string): ParsedLockfile {
  const doc: unknown = JSON.parse(text);
  if (!isObject(doc)) return { packages: [], error: 'invalid' };
  const out = new Collector('npm');
  if (isObject(doc.packages)) {
    for (const [key, entry] of Object.entries(doc.packages)) {
      if (!isObject(entry) || entry.link === true || typeof entry.version !== 'string') continue;
      const at = key.lastIndexOf('node_modules/');
      if (at < 0) continue; // the root project or a workspace folder
      const [name, version] = npmAlias(typeof entry.name === 'string' ? entry.name : key.slice(at + 'node_modules/'.length), entry.version);
      if (!out.add(name, version)) break;
    }
    return out.result();
  }
  // v1: nested, walked without recursion
  const stack: unknown[] = [doc.dependencies];
  while (stack.length > 0) {
    const deps = stack.pop();
    if (!isObject(deps)) continue;
    for (const [key, entry] of Object.entries(deps)) {
      if (!isObject(entry)) continue;
      if (typeof entry.version === 'string') {
        const [name, version] = npmAlias(key, entry.version);
        if (!out.add(name, version)) return out.result();
      }
      if (entry.dependencies !== undefined) stack.push(entry.dependencies);
    }
  }
  return out.result();
}

const NPM_NAME = /^(?:@[^/@\s]+\/)?[^/@\s]+$/;

/** `name@version` with a scoped name allowed; null when there is no version part. */
function splitAt(spec: string): [string, string] | null {
  const at = spec.indexOf('@', 1);
  return at > 0 ? [spec.slice(0, at), spec.slice(at + 1)] : null;
}

/**
 * pnpm-lock.yaml v5–v9: the keys of the top-level `packages:` map.
 * v5 `/name/1.0.0_peer`, v6 `/name@1.0.0(peer)`, v9 `name@1.0.0`.
 */
function pnpmLock(text: string): ParsedLockfile {
  const out = new Collector('npm');
  let inPackages = false;
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    if (!line.startsWith(' ')) {
      inPackages = line.trimEnd() === 'packages:';
      continue;
    }
    if (!inPackages || !/^ {2}\S/.test(line)) continue;
    const key = unquote(line.trim().replace(/:$/, '').replace(/:\s*\{\s*\}$/, ''))
      .replace(/^\//, '')
      .replace(/\(.*$/, '');
    let pair = splitAt(key);
    // a v5 key splits at a peer's "@" into a name with a path in it
    if (!pair || !NPM_NAME.test(pair[0]) || compareVersions('npm', pair[1], pair[1]) === null) {
      // v5: the version is the last path part, peers after "_"
      const v5 = key.replace(/_.*$/, '');
      const slash = v5.lastIndexOf('/');
      if (slash <= 0) continue;
      pair = [v5.slice(0, slash), v5.slice(slash + 1)];
    }
    if (!out.add(pair[0], pair[1])) break;
  }
  return out.result();
}

/** yarn.lock v1 (`version "1.0.0"`) and Berry (`version: 1.0.0`). */
function yarnLock(text: string): ParsedLockfile {
  const out = new Collector('npm');
  let name: string | null = null;
  for (const line of text.split('\n')) {
    if (line === '' || line.startsWith('#')) continue;
    if (!line.startsWith(' ')) {
      name = null;
      if (!line.trimEnd().endsWith(':')) continue;
      const first = unquote(line.trimEnd().slice(0, -1).split(',')[0]!);
      const pair = splitAt(first);
      if (!pair || /^(workspace|link|portal|file|patch|git|git\+\w+|github|https?):/.test(pair[1])) continue;
      // `alias@npm:real@^1` installs `real`
      const spec = pair[1].startsWith('npm:') ? pair[1].slice(4) : '';
      name = spec && splitAt(spec) ? splitAt(spec)![0] : pair[0];
      continue;
    }
    const m = /^ {2}version:? "?([^"\s]+)"?\s*$/.exec(line);
    if (m && name) {
      if (!out.add(name, m[1]!)) break;
      name = null;
    }
  }
  return out.result();
}

/** requirements*.txt: only pinned `name==version` lines (with extras and markers). */
function requirements(text: string): ParsedLockfile {
  const out = new Collector('PyPI');
  for (const raw of text.replace(/\\\r?\n/g, ' ').split('\n')) {
    const line = raw.replace(/(^|\s)#.*$/, '').trim();
    if (line === '' || line.startsWith('-')) continue;
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*===?\s*([^\s;,]+)/.exec(line);
    if (m && !m[2]!.includes('*') && !out.add(m[1]!, m[2]!)) break;
  }
  return out.result();
}

/** poetry.lock: `name` and `version` of each `[[package]]` table. */
function poetryLock(text: string): ParsedLockfile {
  const out = new Collector('PyPI');
  let inPackage = false;
  let name: string | null = null;
  let version: string | null = null;
  const flush = (): boolean => {
    const ok = !(inPackage && name && version) || out.add(name, version);
    name = version = null;
    return ok;
  };
  for (const line of text.split('\n')) {
    if (line.startsWith('[')) {
      if (!flush()) return out.result();
      inPackage = line.trim() === '[[package]]';
      continue;
    }
    if (!inPackage) continue;
    const m = /^(name|version)\s*=\s*"([^"]*)"\s*$/.exec(line);
    if (m) {
      if (m[1] === 'name') name = m[2]!;
      else version = m[2]!;
    }
  }
  flush();
  return out.result();
}
