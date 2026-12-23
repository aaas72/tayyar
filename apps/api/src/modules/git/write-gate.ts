import { stat, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';

export const WRITE_FREEZE_FILE = 'write-freeze';

export type WriteBlock = 'write_freeze' | 'storage_full';

export const WRITE_BLOCK_MESSAGES: Record<WriteBlock, string> = {
  write_freeze: 'Tayyar is in maintenance (backup), writes are paused. Please try again in a few minutes.',
  storage_full: 'Tayyar storage is almost full, writes are paused. Please contact an administrator.',
};

/**
 * Whether Git data may be written now (ADR-040 §10, ADR-034): not while
 * <storage>/write-freeze exists (backups create it; git-ssh sees the same
 * volume) and not below GIT_MIN_FREE_BYTES of free space. Reads go on.
 */
@Injectable()
export class WriteGate {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async blocked(): Promise<WriteBlock | null> {
    const root = this.config.GIT_STORAGE_ROOT;
    if (await stat(join(root, WRITE_FREEZE_FILE)).then(() => true, () => false)) return 'write_freeze';
    if (this.config.GIT_MIN_FREE_BYTES > 0) {
      const fs = await statfs(root);
      if (fs.bavail * fs.bsize < this.config.GIT_MIN_FREE_BYTES) return 'storage_full';
    }
    return null;
  }

  /** For API write endpoints: 503 with a stable code. */
  async assertWritable(): Promise<void> {
    const block = await this.blocked();
    if (block) throw new ServiceUnavailableException(block);
  }
}
