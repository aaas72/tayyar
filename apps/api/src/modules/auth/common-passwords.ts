import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

/**
 * The offline common password list (SECURITY_ARCHITECTURE §5.1, ADR-051):
 * ~164 000 breached passwords of 6+ characters (6–11 only from the most-used
 * list, ADR-078), NFKC + lower case, built by
 * scripts/build-common-passwords.mjs. Only the API holds it; the web form
 * keeps the short embedded list for instant feedback, the API decides.
 */
export const COMMON_PASSWORDS_FILE = join(import.meta.dirname, '../../../assets/common-passwords.txt.gz');

export class CommonPasswordList {
  private readonly entries: Set<string>;

  constructor(file = COMMON_PASSWORDS_FILE) {
    let text: string;
    try {
      text = gunzipSync(readFileSync(file)).toString('utf8');
    } catch {
      // A security control: never run without it.
      throw new Error(`common password list missing or unreadable: ${file}`);
    }
    this.entries = new Set(text.split('\n').filter(Boolean));
    if (this.entries.size < 1000) throw new Error('common password list is too short');
  }

  get size(): number {
    return this.entries.size;
  }

  has(password: string): boolean {
    return this.entries.has(password.normalize('NFKC').toLowerCase());
  }
}
