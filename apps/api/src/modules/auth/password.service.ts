import { Injectable } from '@nestjs/common';
import { hash, verify, type Algorithm } from '@node-rs/argon2';
import { PASSWORD_MAX_LENGTH, passwordProblems, type PasswordProblem } from '@tayyar/shared';
import { generateToken } from '../../core/crypto/tokens.js';
import { CommonPasswordList } from './common-passwords.js';

/** `Algorithm.Argon2id`; the enum is a const enum, unusable under isolatedModules. */
export const ARGON2ID = 2 as Algorithm;

/** SECURITY_ARCHITECTURE §5.1 / ADR-023. Stored in the PHC string. */
export const ARGON2_PARAMS = {
  algorithm: ARGON2ID,
  memoryCost: 64 * 1024, // KiB = 64 MiB
  timeCost: 3,
  parallelism: 1,
  outputLen: 32,
} as const;

const PHC_PARAMS = `$argon2id$v=19$m=${ARGON2_PARAMS.memoryCost},t=${ARGON2_PARAMS.timeCost},p=${ARGON2_PARAMS.parallelism}$`;

/** Upper bound on input fed to Argon2, independent of request validation. */
const MAX_INPUT_CHARS = PASSWORD_MAX_LENGTH * 4;

export class PasswordPolicyError extends Error {
  constructor(readonly problems: PasswordProblem[]) {
    super(`password policy: ${problems.join(', ')}`);
  }
}

@Injectable()
export class PasswordService {
  private dummyHash?: Promise<string>;
  /** Loaded at start; the API does not start without it. */
  private readonly common = new CommonPasswordList();

  /** Throws PasswordPolicyError if the password breaks the shared policy or is on the offline list. */
  assertPolicy(password: string, user: { username: string; email: string }): void {
    const problems = passwordProblems(password, user);
    if (!problems.includes('common') && this.common.has(password)) problems.push('common');
    if (problems.length > 0) throw new PasswordPolicyError(problems);
  }

  hash(password: string): Promise<string> {
    return hash(password, ARGON2_PARAMS);
  }

  /**
   * Verifies against the stored hash. With no hash (unknown user, or not yet
   * activated) a dummy hash is verified so the response takes the same time
   * (SECURITY §5.1 login flow), and the result is always false.
   */
  async verify(storedHash: string | null | undefined, password: string): Promise<boolean> {
    if (password.length > MAX_INPUT_CHARS) return false;
    if (!storedHash) {
      await verify(await this.getDummyHash(), password).catch(() => false);
      return false;
    }
    try {
      return await verify(storedHash, password);
    } catch {
      return false; // malformed stored hash: never authenticates
    }
  }

  /** True if the hash was made with other parameters (rehash after login). */
  needsRehash(storedHash: string): boolean {
    return !storedHash.startsWith(PHC_PARAMS);
  }

  private getDummyHash(): Promise<string> {
    this.dummyHash ??= this.hash(generateToken());
    return this.dummyHash;
  }
}
