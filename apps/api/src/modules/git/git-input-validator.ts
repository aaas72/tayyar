import { Injectable } from '@nestjs/common';
import { isObjectId, isValidRefName, normalizeRepoPath } from '@tayyar/shared';
import { GitRunner } from './git-runner.js';

/**
 * GIT_ENGINE_DESIGN §5. The pure rules live in @tayyar/shared (the web shows
 * the same hints); a branch name the platform will create is also checked by
 * `git check-ref-format --branch`, the authority on what git accepts.
 */
@Injectable()
export class GitInputValidator {
  constructor(private readonly runner: GitRunner) {}

  isObjectId(value: string): boolean {
    return isObjectId(value);
  }

  isRefName(value: string): boolean {
    return isValidRefName(value);
  }

  /** Normalised path or null (see normalizeRepoPath). */
  path(value: string): string | null {
    return normalizeRepoPath(value);
  }

  async isBranchName(name: string): Promise<boolean> {
    if (!isValidRefName(name)) return false;
    const result = await this.runner.run({ args: ['check-ref-format', '--branch', name] });
    return result.exitCode === 0 && result.stdout.toString('utf8').trimEnd() === name;
  }
}
