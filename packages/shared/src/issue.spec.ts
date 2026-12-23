import { describe, expect, it } from 'vitest';
import {
  closingIssueNumbers,
  CreateIssueSchema,
  CreateLabelSchema,
  ISSUE_LABEL_MAX,
  IssueListQuerySchema,
  SetIssueLabelsSchema,
  UpdateLabelSchema,
} from './issue.js';

describe('closingIssueNumbers', () => {
  it.each([
    ['closes #1', [1]],
    ['Fixes #12 and resolves #3', [3, 12]],
    ['closed #4, fixed #5, resolved #6', [4, 5, 6]],
    ['close #7 fix #8 resolve #9', [7, 8, 9]],
    ['Bu PR kapatır #10', [10]],
    ['FIXES: #11', [11]],
    ['closes #2 closes #2', [2]],
    ['closes #1, #2 (one keyword per number)', [1]],
  ])('%s', (text, numbers) => {
    expect(closingIssueNumbers(text)).toEqual(numbers);
  });

  it.each([
    ['plain mention', 'see #1'],
    ['inside a word', 'encloses #1 prefixes #2'],
    ['no space', 'closes#1'],
    ['other repository', 'closes other/repo#1'],
    ['number glued to a word', 'closes #1abc'],
    ['zero', 'closes #0'],
    ['too large', 'closes #2147483648'],
    ['inline code', 'text `closes #1` text'],
    ['fenced code', '```\ncloses #1\n```'],
    ['tilde fence', '~~~md\nfixes #2\n~~~\n'],
    ['unclosed fence', 'intro\n```\nfixes #3'],
  ])('ignores %s', (_, text) => {
    expect(closingIssueNumbers(text)).toEqual([]);
  });

  it('counts references after a code block', () => {
    expect(closingIssueNumbers('```\ncloses #1\n```\nfixes #2')).toEqual([2]);
  });
});

describe('IssueListQuerySchema', () => {
  it('defaults and splits labels', () => {
    expect(IssueListQuerySchema.parse({})).toEqual({ state: 'open', sort: 'newest', page: 1 });
    expect(IssueListQuerySchema.parse({ labels: 'hata, soru,hata,' }).labels).toEqual(['hata', 'soru']);
    expect(IssueListQuerySchema.parse({ assignee: 'none' }).assignee).toBe('none');
  });

  it('needs two characters to search and caps the label filter', () => {
    expect(IssueListQuerySchema.safeParse({ q: ' a ' }).success).toBe(false);
    expect(IssueListQuerySchema.safeParse({ q: 'ab' }).success).toBe(true);
    const many = Array.from({ length: ISSUE_LABEL_MAX + 1 }, (_, i) => `l${i}`).join(',');
    expect(IssueListQuerySchema.safeParse({ labels: many }).success).toBe(false);
    expect(IssueListQuerySchema.safeParse({ sort: 'random' }).success).toBe(false);
  });
});

describe('issue and label input', () => {
  it('trims the title and fills defaults', () => {
    expect(CreateIssueSchema.parse({ title: ' Hata ' })).toEqual({ title: 'Hata', body: '', labels: [], assignees: [] });
    expect(CreateIssueSchema.safeParse({ title: '  ' }).success).toBe(false);
  });

  it('normalises label colours and refuses bad ones', () => {
    expect(CreateLabelSchema.parse({ name: ' hata ', color: '#D73A4A' })).toEqual({ name: 'hata', color: '#d73a4a', description: '' });
    for (const color of ['red', '#fff', '#gggggg', 'd73a4a']) expect(CreateLabelSchema.safeParse({ name: 'x', color }).success).toBe(false);
    expect(UpdateLabelSchema.safeParse({}).success).toBe(false);
  });

  it('drops labels repeated in another case', () => {
    expect(SetIssueLabelsSchema.parse({ labels: ['Hata', 'hata', 'soru'] }).labels).toEqual(['hata', 'soru']);
  });
});
