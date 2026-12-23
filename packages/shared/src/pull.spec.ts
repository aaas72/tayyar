import { describe, expect, it } from 'vitest';
import { CreatePullRequestSchema, defaultMergeMessage, MergePullRequestSchema, PULL_TITLE_MAX, UpdatePullRequestSchema } from './pull.js';

const oid = 'a'.repeat(40);

describe('CreatePullRequestSchema', () => {
  it('fills body and draft, trims the title', () => {
    expect(CreatePullRequestSchema.parse({ title: '  Başlık ', source: 'feat/x', target: 'main' })).toEqual({ title: 'Başlık', body: '', source: 'feat/x', target: 'main', draft: false });
  });

  it.each([
    ['same branches', { title: 't', source: 'main', target: 'main' }],
    ['empty title', { title: '   ', source: 'a', target: 'b' }],
    ['long title', { title: 'x'.repeat(PULL_TITLE_MAX + 1), source: 'a', target: 'b' }],
    ['invalid branch', { title: 't', source: 'a..b', target: 'main' }],
  ])('rejects %s', (_, input) => {
    expect(CreatePullRequestSchema.safeParse(input).success).toBe(false);
  });
});

describe('UpdatePullRequestSchema', () => {
  it('needs at least one field', () => {
    expect(UpdatePullRequestSchema.safeParse({}).success).toBe(false);
    expect(UpdatePullRequestSchema.safeParse({ draft: true }).success).toBe(true);
  });
});

describe('MergePullRequestSchema', () => {
  it('accepts merge and squash with the expected head', () => {
    expect(MergePullRequestSchema.parse({ method: 'squash', expectedHeadOid: oid })).toEqual({ method: 'squash', expectedHeadOid: oid });
  });

  it.each([
    ['rebase', { method: 'rebase', expectedHeadOid: oid }],
    ['missing head', { method: 'merge' }],
    ['short head', { method: 'merge', expectedHeadOid: 'abc' }],
    ['blank message', { method: 'merge', expectedHeadOid: oid, message: '  ' }],
    ['unknown field', { method: 'merge', expectedHeadOid: oid, deleteSource: true, extra: 1 }],
  ])('rejects %s', (_, input) => {
    expect(MergePullRequestSchema.safeParse(input).success).toBe(false);
  });
});

describe('defaultMergeMessage', () => {
  const pr = { number: 7, title: 'Giriş sayfası', source: 'feat/login' };

  it('merge commit: names the pull request and the branch', () => {
    expect(defaultMergeMessage('merge', pr)).toBe('Merge pull request #7 from feat/login\n\nGiriş sayfası');
  });

  it('squash: title with the number, then the commit subjects', () => {
    expect(defaultMergeMessage('squash', pr, ['first', 'second'])).toBe('Giriş sayfası (#7)\n\n* first\n* second');
    expect(defaultMergeMessage('squash', pr)).toBe('Giriş sayfası (#7)');
  });
});
