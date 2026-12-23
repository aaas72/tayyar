import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type { Db } from '../src/core/prisma/prisma.service.js';
import { appClient, attempt } from './helpers/db.js';

/**
 * Phase 8 migration (ADR-044, DATABASE_DESIGN §2.3): releases. Every
 * statement runs as tayyar_app in an always-rolled-back transaction.
 */
describe('Phase 8 schema (e2e)', () => {
  let app: PrismaClient;

  beforeAll(() => {
    app = appClient();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  const name = () => `p8-${randomUUID().slice(0, 8)}`;
  const A = 'a'.repeat(40);

  async function fixture(tx: Db) {
    const username = name();
    const user = await tx.user.create({ data: { username, email: `${username}@example.invalid`, displayName: 'Schema Probe' } });
    const namespace = await tx.namespace.create({ data: { path: username, kind: 'USER', userId: user.id } });
    const repo = await tx.repository.create({ data: { namespaceId: namespace.id, createdById: user.id, slug: 'demo', activeSlug: 'demo' } });
    return { user, repo };
  }
  type Fixture = Awaited<ReturnType<typeof fixture>>;

  const release = (f: Fixture, extra: Record<string, unknown> = {}) => ({
    repositoryId: f.repo.id,
    tagName: 'v1.0.0',
    targetSha: A,
    title: 'Birinci sürüm',
    authorId: f.user.id,
    ...extra,
  });

  it('defaults to a draft without a publication time', async () => {
    let created: Record<string, unknown> = {};
    await attempt(app, async (tx) => {
      created = await tx.release.create({ data: release(await fixture(tx)) });
    });
    expect(created).toMatchObject({ isDraft: true, isPrerelease: false, notes: '', publishedAt: null });
  });

  it('accepts SemVer tags with pre-release and build parts, and SHA-256 targets', async () => {
    const error = await attempt(app, async (tx) => {
      const f = await fixture(tx);
      for (const tagName of ['v0.0.1', 'v1.0.0-rc.1', 'v1.0.0-x-y.0.a1', 'v1.0.0+build.5', 'v1.0.0-beta+exp.sha.5114f85', 'v12345678901234567890.0.0']) {
        await tx.release.create({ data: release(f, { tagName }) });
      }
      await tx.release.create({ data: release(f, { tagName: 'v2.0.0', targetSha: 'b'.repeat(64), isDraft: false, publishedAt: new Date() }) });
    });
    expect(error).toBeUndefined();
  });

  it('one release per tag in a repository', async () => {
    const error = await attempt(app, async (tx) => {
      const f = await fixture(tx);
      await tx.release.create({ data: release(f) });
      await tx.release.create({ data: release(f) });
    });
    expect(error?.message).toMatch(/Unique constraint|tag_name/);
  });

  it.each([
    ['a tag without v', { tagName: '1.0.0' }, 'releases_tag_name_semver'],
    ['a two-part version', { tagName: 'v1.0' }, 'releases_tag_name_semver'],
    ['a leading zero', { tagName: 'v1.01.0' }, 'releases_tag_name_semver'],
    ['a numeric pre-release with a leading zero', { tagName: 'v1.0.0-01' }, 'releases_tag_name_semver'],
    ['an empty pre-release part', { tagName: 'v1.0.0-rc..1' }, 'releases_tag_name_semver'],
    ['a trailing newline', { tagName: 'v1.0.0\n' }, 'releases_tag_name_semver'],
    ['a tag over 255', { tagName: `v1.0.0-${'a'.repeat(250)}` }, 'releases_tag_name_semver'],
    ['a bad target', { targetSha: 'main' }, 'releases_target_sha_format'],
    ['an empty title', { title: '' }, 'releases_title_length'],
    ['a title over 256', { title: 'x'.repeat(257) }, 'releases_title_length'],
    ['notes over 65536', { notes: 'x'.repeat(65_537) }, 'releases_notes_length'],
    ['a draft with a publication time', { publishedAt: new Date() }, 'releases_published'],
    ['a published release without a time', { isDraft: false }, 'releases_published'],
  ])('refuses %s', async (_label, extra, constraint) => {
    const error = await attempt(app, async (tx) => {
      await tx.release.create({ data: release(await fixture(tx), extra) });
    });
    expect(error?.message).toContain(constraint);
  });
});
