import { rmSync } from 'node:fs';
import { gitSync, gitTestConfig, tempStorageRoot } from '../../../test/helpers/git-fixture.js';
import { GitInputValidator } from './git-input-validator.js';
import { GitRunner } from './git-runner.js';

/** Deterministic PRNG (mulberry32), so a failing case can be reproduced from the seed. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALPHABET = ['a', 'b', 'z', '0', '9', '.', '/', '-', '_', '@', '{', '}', '~', '^', ':', '?', '*', '[', '\\', ' ', '\t', '\n', 'ç', 'ş', '\x7f', '\x01', 'l', 'o', 'c', 'k'];

describe('GitInputValidator (property test against git check-ref-format)', () => {
  let root: string;
  let validator: GitInputValidator;

  beforeAll(async () => {
    root = tempStorageRoot();
    const runner = new GitRunner(gitTestConfig(root));
    await runner.onModuleInit();
    validator = new GitInputValidator(runner);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('accepts only names git also accepts, unchanged (seeded random inputs)', async () => {
    const seed = 20261206;
    const random = prng(seed);
    let accepted = 0;
    for (let i = 0; i < 4000; i++) {
      const length = 1 + Math.floor(random() * 12);
      const name = Array.from({ length }, () => ALPHABET[Math.floor(random() * ALPHABET.length)]).join('');
      if (!validator.isRefName(name)) continue;
      accepted++;
      let output: string;
      try {
        output = gitSync(null, ['check-ref-format', '--branch', name]);
      } catch {
        throw new Error(`seed ${seed}, case ${i}: ${JSON.stringify(name)} accepted by us, rejected by git`);
      }
      expect(output, `seed ${seed}, case ${i}`).toBe(name);
    }
    // The generator must actually exercise the accepting side.
    expect(accepted).toBeGreaterThan(200);
  }, 60_000);

  it('confirms branch names with git itself', async () => {
    expect(await validator.isBranchName('main')).toBe(true);
    expect(await validator.isBranchName('release/1.0')).toBe(true);
    for (const bad of ['-main', 'HEAD', 'a..b', 'a b', '@{-1}', 'x.lock', '']) {
      expect(await validator.isBranchName(bad)).toBe(false);
    }
  });

  it('validates object ids and paths', () => {
    expect(validator.isObjectId('a'.repeat(40))).toBe(true);
    expect(validator.isObjectId('A'.repeat(40))).toBe(false);
    expect(validator.isObjectId('a'.repeat(39))).toBe(false);
    expect(validator.path('src/')).toBe('src');
    expect(validator.path('../etc')).toBeNull();
  });
});
