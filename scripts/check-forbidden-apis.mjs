#!/usr/bin/env node
/**
 * Fails when source code uses APIs forbidden by the architecture docs:
 *
 *  - `child_process.exec` / `execSync`: always run through a shell
 *    (GIT_ENGINE_DESIGN §3, "Kural").
 *  - Any options object with `shell` set to something other than literal
 *    `false` (`shell: true`, `shell: '/bin/sh'`, `shell: someVar`).
 *  - `$queryRawUnsafe` / `$executeRawUnsafe`: SQL built from strings
 *    (SECURITY_ARCHITECTURE T5).
 *  - Any use of `child_process` in API source (`apps/api/src`, tests
 *    excepted) outside `GitRunner`, the only way to run git
 *    (GIT_ENGINE_DESIGN §4), and `pg-tools.ts`, which runs only the
 *    configured pg_dump / pg_restore for backups (ADR-050 §8). Likewise in
 *    `apps/git-ssh/src` outside `serve.mjs`, the SSH forced command (ADR-040),
 *    and anywhere in `apps/runner/src`, which uses the Docker Engine API (ADR-060).
 *
 * Uses the TypeScript AST, so comments and strings do not trigger it and
 * aliases (`import * as cp`, `require('node:child_process')`, renamed imports)
 * are still caught.
 *
 * Usage: node scripts/check-forbidden-apis.mjs [dir-or-file ...]
 * Without arguments it scans the default source roots of the monorepo.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const ROOT = resolve(import.meta.dirname, '..');
const DEFAULT_ROOTS = ['apps', 'packages', 'scripts', 'infrastructure'];
const SKIP_DIRS = new Set(['node_modules', 'dist', '.next', 'generated', 'coverage', '__fixtures__']);
const EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
const CHILD_PROCESS = new Set(['child_process', 'node:child_process']);
const SHELL_FUNCTIONS = new Set(['exec', 'execSync']);
const UNSAFE_SQL = new Set(['$queryRawUnsafe', '$executeRawUnsafe']);
/** Source trees where only the listed files may start processes. */
const SPAWN_RULES = [
  { source: /^apps\/api\/src\//, spawners: ['apps/api/src/modules/git/git-runner.ts', 'apps/api/src/modules/maintenance/pg-tools.ts'], tests: /\.spec\.tsx?$/ },
  { source: /^apps\/git-ssh\/src\//, spawners: ['apps/git-ssh/src/serve.mjs'], tests: /\.test\.mjs$/ },
  // The CI runner talks to Docker over its API (ADR-060 §4): it starts no process at all.
  { source: /^apps\/runner\/src\//, spawners: [], tests: /^$/ },
];

/** Files that must not touch child_process at all; returns the allowed spawners, or null. */
function restrictedSpawner(fileName) {
  const path = fileName.split('\\').join('/');
  const rule = SPAWN_RULES.find((r) => r.source.test(path));
  if (!rule || rule.spawners.includes(path) || rule.tests.test(path)) return null;
  return rule.spawners.join(' or ') || 'no file here (no process may be started)';
}

function* walk(path) {
  const stat = statSync(path);
  if (stat.isFile()) {
    if (EXTENSIONS.has(extname(path))) yield path;
    return;
  }
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
    yield* walk(join(path, entry.name));
  }
}

function isChildProcessSpecifier(node) {
  return node && ts.isStringLiteralLike(node) && CHILD_PROCESS.has(node.text);
}

function isRequireOfChildProcess(node) {
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'require' &&
    isChildProcessSpecifier(node.arguments[0])
  );
}

function memberName(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return node.argumentExpression.text;
  }
  return undefined;
}

function propertyName(node) {
  if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) return node.text;
  return undefined;
}

/** @returns {{ file: string, line: number, rule: string }[]} */
export function checkSource(fileName, text) {
  const kind = fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
  const findings = [];
  /** Local identifiers bound to the child_process module object. */
  const moduleAliases = new Set();
  const spawner = restrictedSpawner(fileName);
  const restricted = spawner !== null;
  const RUNNER_ONLY = `child_process is only used by ${spawner}`;

  const report = (node, rule) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    findings.push({ file: fileName, line: line + 1, rule });
  };

  const visit = (node) => {
    // import { exec } / import { exec as run } / import * as cp / import cp from 'child_process'
    if (ts.isImportDeclaration(node) && isChildProcessSpecifier(node.moduleSpecifier)) {
      if (restricted) report(node, RUNNER_ONLY);
      const clause = node.importClause;
      if (clause?.name) moduleAliases.add(clause.name.text);
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) moduleAliases.add(bindings.name.text);
      if (bindings && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) {
          const imported = (el.propertyName ?? el.name).text;
          if (SHELL_FUNCTIONS.has(imported)) report(el, `child_process.${imported} runs a shell`);
        }
      }
    }

    // import('child_process') / require('child_process') anywhere in restricted API files
    if (
      restricted &&
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword || isRequireOfChildProcess(node)) &&
      isChildProcessSpecifier(node.arguments[0])
    ) {
      report(node, RUNNER_ONLY);
    }

    // const cp = require('child_process') / const { exec } = require('child_process')
    if (ts.isVariableDeclaration(node) && node.initializer && isRequireOfChildProcess(node.initializer)) {
      if (ts.isIdentifier(node.name)) moduleAliases.add(node.name.text);
      if (ts.isObjectBindingPattern(node.name)) {
        for (const el of node.name.elements) {
          const imported = el.propertyName ? propertyName(el.propertyName) : propertyName(el.name);
          if (imported && SHELL_FUNCTIONS.has(imported)) report(el, `child_process.${imported} runs a shell`);
        }
      }
    }

    // cp.exec(...), cp['execSync'], require('child_process').exec
    const name = memberName(node);
    if (name && SHELL_FUNCTIONS.has(name)) {
      const target = node.expression;
      if ((ts.isIdentifier(target) && moduleAliases.has(target.text)) || isRequireOfChildProcess(target)) {
        report(node, `child_process.${name} runs a shell`);
      }
    }

    // prisma.$queryRawUnsafe / prisma['$executeRawUnsafe']
    if (name && UNSAFE_SQL.has(name)) report(node, `${name} is forbidden, use tagged $queryRaw`);

    // { shell: <anything but false> }
    if (
      (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
      propertyName(node.name) === 'shell' &&
      !(ts.isPropertyAssignment(node) && node.initializer.kind === ts.SyntaxKind.FalseKeyword)
    ) {
      report(node, 'process options must not enable a shell (shell must be false)');
    }

    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

export function checkPaths(paths) {
  const findings = [];
  for (const path of paths) {
    for (const file of walk(path)) {
      findings.push(...checkSource(relative(ROOT, file), readFileSync(file, 'utf8')));
    }
  }
  return findings;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  const paths = (args.length > 0 ? args : DEFAULT_ROOTS).map((p) => resolve(ROOT, p));
  const findings = checkPaths(paths);
  for (const f of findings) console.error(`${f.file}:${f.line}  ${f.rule}`);
  if (findings.length > 0) {
    console.error(`\ncheck-forbidden-apis: ${findings.length} forbidden API use(s). See docs/architecture/GIT_ENGINE_DESIGN.md.`);
    process.exit(1);
  }
  console.log('check-forbidden-apis: ok');
}
