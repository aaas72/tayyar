import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { checkPaths, checkSource } from './check-forbidden-apis.mjs';

const FIXTURES = resolve(import.meta.dirname, '__fixtures__');
const SCRIPT = resolve(import.meta.dirname, 'check-forbidden-apis.mjs');

test('reports every marked violation, on the marked lines', () => {
  const file = join(FIXTURES, 'forbidden', 'violations.ts');
  const expected = readFileSync(file, 'utf8')
    .split('\n')
    .flatMap((line, i) => {
      const m = /\/\/ VIOLATION(?: x(\d+))?/.exec(line);
      return m ? Array(Number(m[1] ?? 1)).fill(i + 1) : [];
    });
  const actual = checkPaths([file]).map((f) => f.line);
  assert.deepEqual(actual.sort((a, b) => a - b), expected);
});

test('does not report allowed patterns, comments or strings', () => {
  assert.deepEqual(checkPaths([join(FIXTURES, 'allowed')]), []);
});

test('the CI runner starts no process, tests included', () => {
  const imports = "import { spawn } from 'node:child_process';\n";
  assert.equal(checkSource('apps/runner/src/job.ts', imports).length, 1);
  assert.equal(checkSource('apps/runner/src/docker.spec.ts', imports).length, 1);
  assert.match(checkSource('apps/runner/src/main.ts', imports)[0].rule, /no process may be started/);
});

test('API source may only spawn processes in GitRunner and the backup pg tools', () => {
  const imports = "import { spawn } from 'node:child_process';\n";
  const dynamic = "const cp = await import('node:child_process');\n";
  const required = "const cp = require('child_process');\n";
  for (const text of [imports, dynamic, required]) {
    assert.equal(checkSource('apps/api/src/modules/repositories/x.ts', text).length, 1, text);
  }
  assert.deepEqual(checkSource('apps/api/src/modules/git/git-runner.ts', imports), []);
  assert.deepEqual(checkSource('apps/api/src/modules/maintenance/pg-tools.ts', imports), []);
  assert.equal(checkSource('apps/api/src/modules/maintenance/backup.ts', imports).length, 1);
  assert.equal(checkSource('apps/api/src/cli/backup.ts', imports).length, 1);
  assert.deepEqual(checkSource('apps/api/src/modules/git/git-runner.spec.ts', imports), []);
  assert.deepEqual(checkSource('apps/api/test/helpers/git-fixture.ts', imports), []);
  assert.deepEqual(checkSource('apps/web/scripts/ui-smoke.mjs', imports), []);
});

test('git-ssh may only spawn processes in serve.mjs', () => {
  const imports = "import { spawn } from 'node:child_process';\n";
  assert.equal(checkSource('apps/git-ssh/src/keys.mjs', imports).length, 1);
  assert.match(checkSource('apps/git-ssh/src/keys.mjs', imports)[0].rule, /apps\/git-ssh\/src\/serve\.mjs/);
  assert.deepEqual(checkSource('apps/git-ssh/src/serve.mjs', imports), []);
  assert.deepEqual(checkSource('apps/git-ssh/src/protocol.test.mjs', imports), []);
});

test('CLI exits non-zero on violations and zero on clean code', () => {
  const bad = spawnSync(process.execPath, [SCRIPT, join(FIXTURES, 'forbidden')], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /forbidden API use/);

  const good = spawnSync(process.execPath, [SCRIPT, join(FIXTURES, 'allowed')], { encoding: 'utf8' });
  assert.equal(good.status, 0, good.stderr);
});

test('the repository itself is clean', () => {
  const repo = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
  assert.equal(repo.status, 0, repo.stderr);
});
