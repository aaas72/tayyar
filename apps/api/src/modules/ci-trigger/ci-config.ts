import { CI_CONFIG_MAX_BYTES, CiConfigSchema, ciConfigProblemText, type CiConfig } from '@tayyar/shared';
import { isMap, isNode, isScalar, LineCounter, parseDocument, type Document } from 'yaml';
import { z } from 'zod';
import { serverText, type ServerText, type TextParams } from '../../core/i18n/server-text.js';

/**
 * A configuration error is a code with its values (ADR-084): `line` and
 * `path` say where, the rest what. The web words it (`server.codes`), with
 * the GitHub Actions hints for unknown keys (ADR-060 §2).
 */
export type CiConfigResult = { ok: true; config: CiConfig } | { ok: false; error: ServerText };

const localeErrors = { tr: z.locales.tr().localeError, en: z.locales.en().localeError };

/**
 * `.tayyar/ci.yml` → configuration, or one error that says where (line)
 * and what. YAML 1.2 core schema only: no custom tags, no aliases (no
 * expansion bombs), duplicate keys are errors.
 */
export function parseCiConfig(source: Buffer | string): CiConfigResult {
  const bytes = typeof source === 'string' ? Buffer.byteLength(source) : source.length;
  if (bytes > CI_CONFIG_MAX_BYTES) return { ok: false, error: serverText('ci_config_too_large', { kb: CI_CONFIG_MAX_BYTES / 1024 }) };
  const text = typeof source === 'string' ? source : source.toString('utf8');
  if (text.includes('\uFFFD')) return { ok: false, error: serverText('ci_config_not_utf8') };

  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, version: '1.2', schema: 'core', uniqueKeys: true, merge: false, prettyErrors: false });
  if (doc.errors.length > 0) {
    const e = doc.errors[0]!;
    const line = lineCounter.linePos(e.pos[0]).line;
    return { ok: false, error: serverText('ci_config_yaml', { line, detail: e.code }) };
  }
  let data: unknown;
  try {
    data = doc.toJS({ maxAliasCount: 0 });
  } catch {
    return { ok: false, error: serverText('ci_config_aliases') };
  }
  if (data === null || data === undefined) return { ok: false, error: serverText('ci_config_empty') };

  const parsed = CiConfigSchema.safeParse(data, { error: localeErrors.tr });
  if (parsed.success) return { ok: true, config: { ...parsed.data, jobs: inFileOrder(doc, parsed.data.jobs) } };

  const issue = specific(first(parsed.error.issues), []);
  const path = issue.path;
  let code = 'ci_config_invalid';
  let params: TextParams;
  let at = path;
  if (issue.code === 'invalid_type' && path.length > 0 && valueAt(data, path) === undefined) {
    code = 'ci_config_required';
    params = { field: String(path.at(-1)) };
  } else if (issue.code === 'invalid_type' && issue.expected === 'string' && ['boolean', 'number'].includes(typeof valueAt(data, path))) {
    // `run: true`, `image: 3.12`: YAML read a word or number as another type.
    code = 'ci_config_expected_text';
    params = { value: String(valueAt(data, path)), kind: typeof valueAt(data, path) === 'boolean' ? 'boolean' : 'number' };
  } else if (issue.code === 'unrecognized_keys') {
    const key = issue.keys[0]!;
    at = [...path, key];
    code = 'ci_config_unknown_key';
    params = { key };
  } else {
    // zod's own wording in each language; the schema's own problems are codes worded by the shared package
    const english = CiConfigSchema.safeParse(data, { error: localeErrors.en });
    const en = english.success ? issue.message : specific(first(english.error.issues), []).message;
    params = { message: ciConfigProblemText(issue.message, 'tr'), messageEn: ciConfigProblemText(en, 'en') };
  }
  const line = lineOf(doc, lineCounter, at);
  return { ok: false, error: serverText(code, { ...(line ? { line } : {}), ...(at.length > 0 ? { path: at.join('.') } : {}), ...params }) };
}

type Issue = z.core.$ZodIssue;
type Key = string | number;

function valueAt(data: unknown, path: Key[]): unknown {
  let v = data;
  for (const k of path) {
    if (v === null || typeof v !== 'object') return undefined;
    v = (v as Record<Key, unknown>)[k];
  }
  return v;
}

/** An unknown key says more than what is missing next to it ("uses" vs "run"). */
const first = (issues: readonly Issue[]): Issue => issues.find((i) => i.code === 'unrecognized_keys') ?? issues[0]!;

/**
 * A union (a step is a string or an object, `on:` has three forms) reports
 * "invalid input" with one issue list per branch: the useful one is the
 * branch that got past the type check.
 */
function specific(issue: Issue, base: Key[]): Issue & { path: Key[] } {
  const path = [...base, ...issue.path.filter((p): p is Key => typeof p !== 'symbol')];
  if (issue.code === 'invalid_union') {
    const branch = issue.errors.find((b) => b.length > 0 && !(b[0]!.code === 'invalid_type' && b[0]!.path.length === 0));
    if (branch) return specific(first(branch), path);
  }
  return { ...issue, path };
}

/** Line of the deepest node on `path` that exists (keys first, then values). */
function lineOf(doc: Document, counter: LineCounter, path: (string | number)[]): number | null {
  for (let n = path.length; n >= 0; n--) {
    const node = n === 0 ? doc.contents : doc.getIn(path.slice(0, n), true);
    if (isNode(node) && node.range && (n === 0 || typeof path[n - 1] === 'number')) return counter.linePos(node.range[0]).line;
    if (n > 0) {
      const parent = n === 1 ? doc.contents : doc.getIn(path.slice(0, n - 1), true);
      const key = path[n - 1];
      if (parent && typeof parent === 'object' && 'items' in parent && Array.isArray(parent.items)) {
        for (const item of parent.items as unknown[]) {
          if (item && typeof item === 'object' && 'key' in item) {
            const k = (item as { key: unknown }).key;
            if (isNode(k) && k.range && (k as { value?: unknown }).value === key) return counter.linePos(k.range[0]).line;
          }
        }
      }
      if (isNode(node) && node.range) return counter.linePos(node.range[0]).line;
    }
  }
  return null;
}

/**
 * Jobs in the order they are written: a JavaScript object puts keys that
 * look like integers ("1", "2") first, so the YAML map decides the order.
 */
function inFileOrder<J extends { name: string }>(doc: Document, jobs: J[]): J[] {
  const node = doc.get('jobs', true);
  if (!isMap(node)) return jobs;
  const order = new Map(node.items.map((pair, i) => [isScalar(pair.key) ? String(pair.key.value) : String(pair.key), i]));
  return [...jobs].sort((a, b) => (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0));
}
