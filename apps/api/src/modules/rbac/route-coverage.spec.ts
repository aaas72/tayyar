import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PATH_METADATA } from '@nestjs/common/constants.js';
import { CiController } from '../ci/ci.controller.js';
import { GitHttpController } from '../git-transport/git-http.controller.js';
import { ProjectsController } from '../projects/projects.controller.js';
import { IssuesController } from '../issues/issues.controller.js';
import { PullRequestsController } from '../pull-requests/pull-requests.controller.js';
import { ArchiveController } from '../repositories/archive.controller.js';
import { AdminReposController } from '../repositories/admin-repos.controller.js';
import { BranchProtectionController } from '../repositories/branch-protection.controller.js';
import { BranchesController } from '../repositories/branches.controller.js';
import { HistoryController } from '../repositories/history.controller.js';
import { NamespacesController } from '../repositories/namespaces.controller.js';
import { RepositoriesController } from '../repositories/repositories.controller.js';
import { RepositoryContentController } from '../repositories/repository-content.controller.js';
import { ReleasesController } from '../releases/releases.controller.js';
import { TagsController } from '../releases/tags.controller.js';
import { NO_RESOURCE_PERMISSION, REQUIRED_PERMISSION } from './permission.guard.js';

/**
 * B10: every route of the resource controllers names its permission
 * (@RequirePermission) or says explicitly why it has none. A new route
 * without either fails here instead of shipping unchecked.
 */
const LISTED: Function[] = [ProjectsController, RepositoriesController, RepositoryContentController, NamespacesController, AdminReposController, GitHttpController, BranchesController, BranchProtectionController, HistoryController, PullRequestsController, IssuesController, TagsController, ReleasesController, ArchiveController, CiController];

/** Every controller in src/modules, found on disk, so a new one cannot be forgotten in the list above. */
const modulesDir = join(import.meta.dirname, '..');
const files = readdirSync(modulesDir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.controller.ts'));
const discovered = (await Promise.all(files.map((f) => import(join(modulesDir, f)) as Promise<Record<string, unknown>>)))
  .flatMap((m) => Object.values(m))
  .filter((v): v is Function => typeof v === 'function' && Reflect.getMetadata(PATH_METADATA, v) !== undefined);

/** A route that names a project or repository in its path acts on a resource. */
const onResource = (controller: Function) =>
  Object.getOwnPropertyNames(controller.prototype)
    .map((name) => (controller.prototype as Record<string, unknown>)[name])
    .some((handler) => typeof handler === 'function' && /:(namespace|repo|slug)\b/.test(`${Reflect.getMetadata(PATH_METADATA, controller)}/${Reflect.getMetadata(PATH_METADATA, handler) ?? ''}`) && Reflect.getMetadata(PATH_METADATA, handler) !== undefined);

describe('route coverage (B10)', () => {
  it('finds the controllers on disk', () => {
    expect(discovered.length).toBeGreaterThan(30);
    for (const c of LISTED) expect(discovered).toContain(c);
  });

  for (const controller of [...new Set([...LISTED, ...discovered.filter(onResource)])]) {
    const proto = controller.prototype as unknown as Record<string, unknown>;
    const routes = Object.getOwnPropertyNames(proto)
      .filter((name) => name !== 'constructor')
      .map((name) => [name, proto[name] as object] as const)
      .filter(([, handler]) => Reflect.getMetadata(PATH_METADATA, handler) !== undefined);

    it(`${controller.name} has routes`, () => {
      expect(routes.length).toBeGreaterThan(0);
    });

    it.each(routes.map(([name, handler]) => [name, handler]))(`${controller.name}.%s is covered`, (_name, handler) => {
      const required = Reflect.getMetadata(REQUIRED_PERMISSION, handler);
      const exempt = Reflect.getMetadata(NO_RESOURCE_PERMISSION, handler);
      expect(Boolean(required) !== Boolean(exempt)).toBe(true);
    });
  }
});
