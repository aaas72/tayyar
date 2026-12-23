import { describe, expect, it } from 'vitest';
import { CreateRepositoryRequestSchema, GITIGNORE_TEMPLATE_LABELS, GitignoreTemplateSchema, TemplateNameSchema, UpdateRepositoryRequestSchema } from './repo.js';

/** ADR-065: template names, the starter .gitignore choice and the template flag. */
describe('repository template schemas', () => {
  it.each(['ayse/site-iskeleti', 'web-ekibi/kurumsal.site', 'AYSE/Site'])('accepts the template name %s (lower-cased)', (name) => {
    expect(TemplateNameSchema.parse(name)).toBe(name.toLowerCase());
  });

  it.each(['site', 'a/b/c', '../etc', 'ayse/', '/site', 'ayse/..', 'ayse/site.git/x', 'ay se/site', `${'a'.repeat(40)}/x`])('refuses the template name %j', (name) => {
    expect(TemplateNameSchema.safeParse(name).success).toBe(false);
  });

  it('a template excludes README and .gitignore', () => {
    expect(CreateRepositoryRequestSchema.safeParse({ slug: 'yeni', template: 'ayse/site' }).success).toBe(true);
    expect(CreateRepositoryRequestSchema.safeParse({ slug: 'yeni', template: 'ayse/site', initReadme: true }).success).toBe(false);
    expect(CreateRepositoryRequestSchema.safeParse({ slug: 'yeni', template: 'ayse/site', gitignore: 'node' }).success).toBe(false);
    expect(CreateRepositoryRequestSchema.parse({ slug: 'yeni', initReadme: true, gitignore: 'python' })).toMatchObject({ initReadme: true, gitignore: 'python' });
  });

  it('only the known .gitignore files, each with a label', () => {
    expect(GitignoreTemplateSchema.options).toEqual(['node', 'python']);
    expect(Object.keys(GITIGNORE_TEMPLATE_LABELS)).toEqual(GitignoreTemplateSchema.options);
    expect(CreateRepositoryRequestSchema.safeParse({ slug: 'yeni', gitignore: 'ruby' }).success).toBe(false);
  });

  it('templateScope: MEMBERS, EVERYONE or null; alone it is a change', () => {
    for (const templateScope of ['MEMBERS', 'EVERYONE', null]) expect(UpdateRepositoryRequestSchema.safeParse({ templateScope }).success).toBe(true);
    expect(UpdateRepositoryRequestSchema.safeParse({ templateScope: 'ALL' }).success).toBe(false);
    expect(UpdateRepositoryRequestSchema.safeParse({}).success).toBe(false);
    expect(UpdateRepositoryRequestSchema.safeParse({ templateScope: 'MEMBERS', reason: 'x' }).success).toBe(false);
  });
});
