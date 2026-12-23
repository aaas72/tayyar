#!/usr/bin/env node
/**
 * Removes packages that are in a `pnpm deploy --prod` output only because a
 * production dependency declares them as an *optional* peer that happened to
 * be installed in the workspace (e.g. @prisma/client -> prisma CLI, Studio,
 * TypeScript). pnpm records that link in the lockfile, so no install option
 * drops it. Requirement R14: the runtime image holds production dependencies
 * only.
 *
 * Walks the pnpm layout (node_modules/.pnpm/<id>/node_modules/<name>) from the
 * deployed package's own dependencies, follows every sibling link except
 * optional peers that the package does not also list as a dependency, then
 * deletes unreachable store entries and dangling links.
 *
 * Usage: node prune-optional-peers.mjs <deploy-dir>
 */
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

const root = process.argv[2];
if (!root || !existsSync(join(root, 'package.json'))) {
  console.error('usage: prune-optional-peers.mjs <pnpm-deploy-output-dir>');
  process.exit(2);
}
const modules = join(root, 'node_modules');
const store = join(modules, '.pnpm');

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

/** Entries of a node_modules dir, expanding @scope/ dirs. */
function entries(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    if (name === '.pnpm' || name === '.bin' || name.startsWith('.')) return [];
    if (name.startsWith('@')) return readdirSync(join(dir, name)).map((n) => `${name}/${n}`);
    return [name];
  });
}

/** Store entry (`.pnpm/<id>`) that contains a resolved package path. */
function storeEntryOf(realPath) {
  const rel = relative(store, realPath);
  if (rel.startsWith('..')) return undefined;
  return join(store, rel.split(sep)[0]);
}

const reachable = new Set();
const queue = [];
const visit = (linkPath) => {
  if (!existsSync(linkPath)) return;
  const real = realpathSync(linkPath);
  if (reachable.has(real)) return;
  reachable.add(real);
  queue.push(real);
};

const rootPkg = readJson(join(root, 'package.json'));
for (const name of Object.keys({ ...rootPkg.dependencies, ...rootPkg.optionalDependencies })) {
  visit(join(modules, name));
}

while (queue.length > 0) {
  const pkgDir = queue.pop();
  const pkg = readJson(join(pkgDir, 'package.json'));
  const required = new Set(Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies }));
  const optionalPeers = new Set(
    Object.entries(pkg.peerDependenciesMeta ?? {})
      .filter(([, meta]) => meta?.optional)
      .map(([name]) => name),
  );
  // In the pnpm layout a package's dependencies are its siblings.
  const name = pkg.name;
  const siblingsDir = name.startsWith('@') ? dirname(dirname(pkgDir)) : dirname(pkgDir);
  for (const sibling of entries(siblingsDir)) {
    if (sibling === name) continue;
    if (optionalPeers.has(sibling) && !required.has(sibling)) continue;
    visit(join(siblingsDir, sibling));
  }
  // Packages nested inside the package itself (rare, not pnpm-managed).
  for (const nested of entries(join(pkgDir, 'node_modules'))) visit(join(pkgDir, 'node_modules', nested));
}

const keep = new Set([...reachable].map(storeEntryOf).filter(Boolean));
let removed = 0;
for (const id of readdirSync(store)) {
  const entry = join(store, id);
  if (id === 'node_modules' || id.startsWith('.') || keep.has(entry)) continue;
  rmSync(entry, { recursive: true, force: true });
  removed++;
}

// Drop links that now point nowhere (hoisted .pnpm/node_modules, optional-peer siblings).
const linkDirs = [modules, join(store, 'node_modules'), ...[...keep].map((e) => join(e, 'node_modules'))];
for (const dir of linkDirs) {
  for (const name of entries(dir)) {
    const link = join(dir, name);
    if (lstatSync(link).isSymbolicLink() && !existsSync(link)) rmSync(link, { force: true });
  }
}

console.log(`prune-optional-peers: kept ${keep.size} packages, removed ${removed}`);
