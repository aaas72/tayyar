import type { Locale } from '@tayyar/shared';

/**
 * Markdown of generated release notes (ADR-044 §7). User text (pull request
 * titles, commit subjects, names) is escaped so it renders as written and
 * cannot add links, images, HTML or headings to the notes. The headings are
 * in the language of the person who generates them (ADR-084).
 */

export interface NotesPull {
  number: number;
  title: string;
  author: string;
}

export interface NotesCommit {
  oid: string;
  subject: string;
  authorName: string;
}

export interface NotesInput {
  tagName: string;
  previousTag: string | null;
  pulls: NotesPull[];
  commits: NotesCommit[];
  /** the range or a list was cut */
  truncated: boolean;
}

/** Backslash-escapes Markdown punctuation; line breaks become spaces. */
export function escapeMarkdown(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').replace(/[\\`*_{}[\]()<>#+\-.!|~&]/g, '\\$&');
}

export const NOTES_TEXTS: Record<Locale, { changes: string; commits: string; noCommits: string; truncated: string; compare: string; first: string }> = {
  tr: {
    changes: '## Neler değişti',
    commits: "## Commit'ler",
    noCommits: 'Bu aralıkta commit yok.',
    truncated: '_Liste kısaltıldı; tamamı için karşılaştırmaya bakın._',
    compare: '**Karşılaştırma:**',
    first: '**İlk sürüm:**',
  },
  en: {
    changes: "## What's changed",
    commits: '## Commits',
    noCommits: 'No commits in this range.',
    truncated: '_The list was cut; see the comparison for all of it._',
    compare: '**Comparison:**',
    first: '**First release:**',
  },
};

export function buildReleaseNotes(input: NotesInput, locale: Locale = 'tr'): string {
  const t = NOTES_TEXTS[locale];
  const lines: string[] = [];
  if (input.pulls.length > 0) {
    lines.push(t.changes, '');
    for (const p of input.pulls) lines.push(`- ${escapeMarkdown(p.title)} (#${p.number}), ${escapeMarkdown(p.author)}`);
    lines.push('');
  }
  lines.push(t.commits, '');
  if (input.commits.length === 0) lines.push(t.noCommits);
  for (const c of input.commits) lines.push(`- \`${c.oid.slice(0, 7)}\` ${escapeMarkdown(c.subject)} (${escapeMarkdown(c.authorName)})`);
  lines.push('');
  if (input.truncated) lines.push(t.truncated, '');
  lines.push(input.previousTag ? `${t.compare} \`${input.previousTag}...${input.tagName}\`` : `${t.first} \`${input.tagName}\``);
  return `${lines.join('\n')}\n`;
}
