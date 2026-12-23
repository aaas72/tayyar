import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppConfig } from '../../src/core/config/env.js';

/**
 * Test-only helpers that build fixture repositories with the real git CLI
 * (GIT_ENGINE_DESIGN §13: no mocks). They write straight into bare
 * repositories through a temporary index, so no worktree is needed.
 */

const FIXTURE_ENV = {
  PATH: '/usr/bin:/bin',
  LC_ALL: 'C',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'Fixture Author',
  GIT_AUTHOR_EMAIL: 'author@example.invalid',
  GIT_COMMITTER_NAME: 'Fixture Committer',
  GIT_COMMITTER_EMAIL: 'committer@example.invalid',
  GIT_AUTHOR_DATE: '2026-01-02T03:04:05Z',
  GIT_COMMITTER_DATE: '2026-01-02T03:04:05Z',
};

/**
 * On macOS, spawnSync with `input` has been seen to hang (the child never got
 * EOF on stdin) and stalled a whole test run for 25 minutes. A timeout turns
 * that into one retry and, failing again, a clear error. Fixture commands are
 * idempotent (hash-object, mktree, commit-tree with fixed dates).
 */
const FIXTURE_GIT_TIMEOUT_MS = 30_000;

export function gitSync(gitDir: string | null, args: string[], input?: string | Buffer, env: Record<string, string> = {}): string {
  const argv = gitDir ? [`--git-dir=${gitDir}`, ...args] : args;
  const run = () => spawnSync('/usr/bin/git', argv, { input, env: { ...FIXTURE_ENV, HOME: tmpdir(), ...env }, shell: false, timeout: FIXTURE_GIT_TIMEOUT_MS, killSignal: 'SIGKILL' });
  let result = run();
  if (result.error && (result.error as NodeJS.ErrnoException).code === 'ETIMEDOUT') result = run();
  if (result.error) throw new Error(`git ${args[0]} failed: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.toString()}`);
  return result.stdout.toString('utf8').trim();
}

export interface FixtureFile {
  path: string;
  content?: string | Buffer;
  /** 100644 (default), 100755, 120000 (symlink: content = target) or 160000 (submodule: oid) */
  mode?: '100644' | '100755' | '120000' | '160000';
  oid?: string;
}

/** Writes a commit with exactly `files` on `branch` (created or moved). Returns the commit id. */
export function commitFiles(
  gitDir: string,
  files: FixtureFile[],
  opts: { branch: string; message?: string; parent?: string; author?: { name: string; email: string } },
): string {
  const indexDir = mkdtempSync(join(tmpdir(), 'tayyar-index-'));
  const env = { GIT_INDEX_FILE: join(indexDir, 'index') };
  try {
    for (const file of files) {
      const mode = file.mode ?? '100644';
      const oid = mode === '160000' ? (file.oid as string) : gitSync(gitDir, ['hash-object', '-w', '--stdin'], file.content ?? '');
      gitSync(gitDir, ['update-index', '--add', '--cacheinfo', `${mode},${oid},${file.path}`], undefined, env);
    }
    const tree = gitSync(gitDir, ['write-tree'], undefined, env);
    const parents = opts.parent ? ['-p', opts.parent] : [];
    const author: Record<string, string> = opts.author ? { GIT_AUTHOR_NAME: opts.author.name, GIT_AUTHOR_EMAIL: opts.author.email } : {};
    const commit = gitSync(gitDir, ['commit-tree', ...parents, '-m', opts.message ?? 'fixture', tree], undefined, author);
    gitSync(gitDir, ['update-ref', `refs/heads/${opts.branch}`, commit]);
    return commit;
  } finally {
    rmSync(indexDir, { recursive: true, force: true });
  }
}

export function tagCommit(gitDir: string, name: string, commit: string, annotated: boolean): void {
  if (annotated) gitSync(gitDir, ['tag', '-a', '-m', `release ${name}`, name, commit]);
  else gitSync(gitDir, ['update-ref', `refs/tags/${name}`, commit]);
}

/** 1x1 transparent PNG. */
export const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);
export const BINARY_BYTES = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
export const SUBMODULE_OID = 'a'.repeat(40);

export const XSS = {
  readme: [
    '# Fixture',
    '',
    '<script>alert("readme")</script>',
    '<img src=x onerror=alert(1)>',
    '[click](javascript:alert(1))',
    '![logo](docs/logo.png)',
  ].join('\n'),
  html: '<!doctype html><html><body><script>alert("html")</script></body></html>',
  svg: '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>',
  js: 'alert(document.cookie)',
};

export interface StandardFixture {
  main: string;
  feature: string;
  bigSize: number;
}

/**
 * The browsing fixture: nested directories, text, binary, large file,
 * symlink, submodule, odd names, `.gitattributes` drivers, XSS payloads, a
 * branch with "/" in its name, an annotated and a lightweight tag.
 */
export function buildStandardFixture(gitDir: string): StandardFixture {
  const big = 'x'.repeat(200 * 1024);
  const files: FixtureFile[] = [
    { path: 'README.md', content: XSS.readme },
    { path: 'src/index.ts', content: 'export const answer = 42;\n' },
    { path: 'src/run.sh', content: '#!/bin/sh\necho hi\n', mode: '100755' },
    { path: 'a/b/c/deep.txt', content: 'deep\n' },
    { path: 'docs/logo.png', content: PNG_BYTES },
    { path: 'docs/README', content: 'plain readme\n' },
    { path: 'bin/data.bin', content: BINARY_BYTES },
    { path: 'big.txt', content: big },
    { path: 'link', content: 'README.md', mode: '120000' },
    { path: 'vendor/lib', mode: '160000', oid: SUBMODULE_OID },
    { path: '-rf', content: 'dash\n' },
    { path: 'ü ş.txt', content: 'unicode\n' },
    { path: 'page.html', content: XSS.html },
    { path: 'image.svg', content: XSS.svg },
    { path: 'script.js', content: XSS.js },
    { path: '.gitattributes', content: '* diff=evil filter=evil text eol=crlf\n' },
  ];
  const main = commitFiles(gitDir, files, { branch: 'main', message: 'Initial fixture\n\nbody line' });
  const feature = commitFiles(gitDir, [...files, { path: 'feature.txt', content: 'feature\n' }], {
    branch: 'feature/x',
    message: 'Add feature',
    parent: main,
  });
  tagCommit(gitDir, 'v1.0', main, true);
  tagCommit(gitDir, 'light', feature, false);
  return { main, feature, bigSize: big.length };
}

/** A fresh storage root and a config pointing at it. */
export function gitTestConfig(root: string, overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    GIT_STORAGE_ROOT: root,
    GIT_BINARY: '/usr/bin/git',
    GIT_READ_TIMEOUT_MS: 30_000,
    GIT_READ_CONCURRENCY: 8,
    GIT_VIEW_MAX_BYTES: 64 * 1024,
    GIT_RAW_MAX_BYTES: 1024 * 1024,
    GIT_COMMITTER_NAME: 'Tayyar',
    GIT_COMMITTER_EMAIL: 'noreply@tayyar.invalid',
    GIT_TRANSPORT_CONCURRENCY: 4,
    GIT_TRANSPORT_IDLE_TIMEOUT_MS: 60_000,
    GIT_PUSH_MAX_BYTES: 64 * 1024 * 1024,
    GIT_MIN_FREE_BYTES: 0,
    GIT_ARCHIVE_TIMEOUT_MS: 30_000,
    GIT_ARCHIVE_MAX_BYTES: 64 * 1024 * 1024,
    GIT_ARCHIVE_CONCURRENCY: 2,
    ...overrides,
  } as AppConfig;
}

export function tempStorageRoot(): string {
  return mkdtempSync(join(tmpdir(), 'tayyar-'));
}
