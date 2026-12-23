import { open, readdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { decodeText } from '../repositories/content-type.js';
import { MAX_LINE, scanLine } from '../secret-scan/secret-rules.js';

/**
 * Secret check of a build's files before they go live (ADR-066 §6): a build
 * can bake CI secrets or `VITE_*` values into the JavaScript it serves. The
 * push rules of Phase 13 run over every text file; bundles are one long
 * line, so long lines are cut at code separators into pieces the rules can
 * take. An accident guard, not a security boundary (the README says so).
 */

const TEXT_EXTENSIONS = new Set(['.html', '.htm', '.js', '.mjs', '.cjs', '.css', '.json', '.txt', '.xml', '.svg', '.md', '.env', '.yml', '.yaml', '.ts', '.tsx', '.jsx', '.webmanifest', '']);
/** Larger files are not read (fonts and media are not text anyway). */
const MAX_SCAN_FILE = 5 * 1024 * 1024;
const MAX_SCAN_TOTAL = 100 * 1024 * 1024;
const MAX_FINDINGS = 5;

export interface BuildSecretFinding {
  path: string;
  /** the secret rule's id (its label in English: localizedFinding) */
  rule: string;
  label: string;
  preview: string;
}

export async function scanBuildForSecrets(dir: string): Promise<BuildSecretFinding[]> {
  const findings: BuildSecretFinding[] = [];
  let budget = MAX_SCAN_TOTAL;
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const full = join(entry.parentPath, entry.name);
    const path = full.slice(dir.length + 1);
    // source maps repeat the sources; .env files are refused outright below
    if (path.endsWith('.map') || !TEXT_EXTENSIONS.has(extname(entry.name).toLowerCase())) continue;
    const fh = await open(full, 'r');
    let bytes: Buffer;
    try {
      const { size } = await fh.stat();
      if (size > MAX_SCAN_FILE || size > budget) continue;
      budget -= size;
      bytes = await fh.readFile();
    } finally {
      await fh.close();
    }
    const text = decodeText(bytes);
    if (text === null) continue;
    for (const line of pieces(text)) {
      for (const f of scanLine(path, line)) {
        findings.push({ path, rule: f.rule, label: f.label, preview: f.preview });
        if (findings.length >= MAX_FINDINGS) return findings;
      }
    }
  }
  return findings;
}

/** `.env` files are never published (ADR-064: they hold secrets by definition). */
export async function findEnvFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && /^\.env(\..+)?$/.test(e.name) && !/\.(example|sample|template)$/.test(e.name))
    .map((e) => join(e.parentPath, e.name).slice(dir.length + 1));
}

/** Lines, with long ones cut at `;`, `,`, `{`, `}` into pieces of at most MAX_LINE characters. */
export function* pieces(text: string): Generator<string> {
  for (const line of text.split(/\r?\n/)) {
    if (line.length <= MAX_LINE) {
      yield line;
      continue;
    }
    let start = 0;
    while (start < line.length) {
      let end = Math.min(start + MAX_LINE, line.length);
      if (end < line.length) {
        const window = line.slice(start, end);
        const cut = Math.max(window.lastIndexOf(';'), window.lastIndexOf(','), window.lastIndexOf('{'), window.lastIndexOf('}'));
        if (cut > MAX_LINE / 4) end = start + cut + 1;
      }
      yield line.slice(start, end);
      start = end;
    }
  }
}
