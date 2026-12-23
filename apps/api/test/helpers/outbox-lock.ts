import { mkdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

/**
 * The e-mail outbox is one table shared by every test file, and a sender
 * claims every PENDING row it finds. Files that enqueue or send e-mail take
 * this lock for their whole run, so their senders never take each other's
 * rows. A directory is the lock (mkdir is atomic); a holder that died leaves
 * it behind, so a lock older than STALE_MS is taken over.
 */
const LOCK = join(tmpdir(), 'tayyar-e2e-email-outbox.lock');
const STALE_MS = 10 * 60_000;
/** Use as the beforeAll timeout of a file that takes the lock. */
export const OUTBOX_LOCK_WAIT_MS = 5 * 60_000;

export async function lockOutbox(): Promise<() => void> {
  const deadline = Date.now() + OUTBOX_LOCK_WAIT_MS - 5_000;
  for (;;) {
    try {
      mkdirSync(LOCK);
      return () => rmSync(LOCK, { recursive: true, force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        if (Date.now() - statSync(LOCK).mtimeMs > STALE_MS) rmSync(LOCK, { recursive: true, force: true });
      } catch {
        // released meanwhile
      }
      if (Date.now() > deadline) throw new Error('timed out waiting for the e-mail outbox test lock');
      await sleep(200);
    }
  }
}
