import { Injectable, Logger } from '@nestjs/common';
import { GitOutputTooLargeError, GitTimeoutError } from '../git/git.errors.js';
import { GitRunner } from '../git/git-runner.js';
import { addedLines } from './added-lines.js';
import { scanLine, skipFile } from './secret-rules.js';

export interface SecretFinding {
  rule: string;
  label: string;
  commit: string;
  path: string;
  line: number;
  /** `mask()`: first four characters and the length, never the value. */
  preview: string;
}

/** `error`: git could not read the pushed objects; the caller refuses (fail closed, like the hook itself). */
export type SecretScanResult = { complete: true; findings: SecretFinding[] } | { complete: false; reason: 'timeout' | 'too_large' | 'error'; findings: [] };

/** ADR-064 §5. */
export const SCAN_TIMEOUT_MS = 30_000;
export const SCAN_MAX_OUTPUT = 64 * 1024 * 1024;
/** Enough to show and record; the scan stops collecting after this many. */
const MAX_FINDINGS = 200;
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * Secret scanning of a push (ADR-064): the lines added by the commits the
 * push brings, i.e. reachable from the new tips and from no existing ref.
 * Runs in the pre-receive quarantine (`env`), where the new objects are.
 */
@Injectable()
export class SecretScanService {
  private readonly logger = new Logger('SecretScan');

  constructor(private readonly runner: GitRunner) {}

  async scan(gitDir: string, newTips: string[], env: Record<string, string>): Promise<SecretScanResult> {
    const tips = [...new Set(newTips)].filter((oid) => OID.test(oid) && !/^0+$/.test(oid));
    if (tips.length === 0) return { complete: true, findings: [] };
    let output: string;
    try {
      const result = await this.runner.run({
        // Tips are checked hex object names; `--not --all` = only what no existing ref reaches.
        // --cc: merges too, showing only what the merge itself wrote (a resolved conflict).
        args: ['log', '-p', '--cc', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--format=%x00%H', ...tips, '--not', '--all'],
        gitDir,
        extraEnv: env,
        timeoutMs: SCAN_TIMEOUT_MS,
        maxOutputBytes: SCAN_MAX_OUTPUT,
      });
      if (result.exitCode !== 0) {
        this.logger.warn(`secret scan: git log exited with ${result.exitCode}`);
        return { complete: false, reason: 'error', findings: [] };
      }
      output = result.stdout.toString('utf8');
    } catch (err) {
      if (err instanceof GitTimeoutError) return { complete: false, reason: 'timeout', findings: [] };
      if (err instanceof GitOutputTooLargeError) return { complete: false, reason: 'too_large', findings: [] };
      throw err;
    }
    const findings: SecretFinding[] = [];
    for (const added of addedLines(output)) {
      if (skipFile(added.path)) continue;
      for (const f of scanLine(added.path, added.text)) {
        findings.push({ ...f, commit: added.commit, path: added.path, line: added.line });
        if (findings.length >= MAX_FINDINGS) return { complete: true, findings };
      }
    }
    if (findings.length > 0) this.logger.log(`push refused: ${findings.length} possible secret(s) (${[...new Set(findings.map((f) => f.rule))].join(', ')})`);
    return { complete: true, findings };
  }
}
