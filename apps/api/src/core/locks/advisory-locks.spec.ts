import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ADVISORY_LOCKS } from './advisory-locks.js';

const SRC = join(import.meta.dirname, '../..');
const MIGRATIONS = join(import.meta.dirname, '../../../prisma/migrations');

function files(dir: string, test: (name: string) => boolean): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'generated' ? [] : files(path, test);
    return test(name) ? [path] : [];
  });
}
/** Literal single-key locks: pg_advisory_xact_lock(7302001), pg_try_advisory_xact_lock(7_301_004). */
const literalKeys = (text: string) => [...text.matchAll(/pg_(?:try_)?advisory(?:_xact)?_lock\(\s*([\d_]+)\s*\)/g)].map((m) => Number(m[1]!.replaceAll('_', '')));

describe('advisory lock keys', () => {
  it('are unique', () => {
    const values = Object.values(ADVISORY_LOCKS);
    expect(new Set(values).size).toBe(values.length);
  });

  it('keys written into migrations are registered', () => {
    const sql = files(MIGRATIONS, (n) => n.endsWith('.sql')).flatMap((f) => literalKeys(readFileSync(f, 'utf8')));
    expect(sql.length).toBeGreaterThan(0);
    for (const key of sql) expect(Object.values(ADVISORY_LOCKS)).toContain(key);
  });

  it('source code takes single-key locks only through the registry', () => {
    const offenders = files(SRC, (n) => n.endsWith('.ts') && !n.endsWith('.spec.ts')).filter((f) => literalKeys(readFileSync(f, 'utf8')).length > 0);
    expect(offenders).toEqual([]);
  });
});
