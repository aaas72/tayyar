import { readFileSync } from 'node:fs';
import { join } from 'node:path';

let cached: string | undefined;

/** The API package version (apps/api/package.json; /app/package.json in the image). */
export function appVersion(): string {
  if (cached === undefined) {
    try {
      cached = (JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8')) as { version?: string }).version ?? 'unknown';
    } catch {
      cached = 'unknown';
    }
  }
  return cached;
}
