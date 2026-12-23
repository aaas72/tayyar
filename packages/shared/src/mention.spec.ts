import { describe, expect, it } from 'vitest';
import { extractMentions, MENTION_LIMIT, proseOf } from './mention.js';

describe('mentions (ADR-070 §2)', () => {
  it('finds @names in prose, lowercase, once each, in order', () => {
    expect(extractMentions('@Ayse bakar mısın? @mehmet-k ve @ayse, (@elif). @zeynep: tamam\n- @can')).toEqual(['ayse', 'mehmet-k', 'elif', 'zeynep', 'can']);
    expect(extractMentions('Teşekkürler @ayse.')).toEqual(['ayse']);
    expect(extractMentions('**@ayse** _@mehmet_')).toEqual(['ayse']);
  });

  it('skips e-mail addresses, paths, URLs and names that are not usernames', () => {
    expect(extractMentions('ayse@firma.com, x/@ayse, https://site.test/@ayse, a.@ayse, @@ayse')).toEqual([]);
    expect(extractMentions('@ab @-ayse @ayse- @ayşe @' + 'a'.repeat(33))).toEqual([]);
    expect(extractMentions('İsim@ayse')).toEqual([]);
  });

  it('skips code blocks, inline code and links', () => {
    const text = [
      'Önce @ayse',
      '```ts',
      'const x = "@mehmet";',
      '```',
      '~~~~',
      '@elif',
      '~~~',
      'still code @can',
      '~~~~',
      '',
      '    girintili @zeynep',
      '\tsekmeli @deniz',
      '',
      'satır içi `@ali` ve ``a ` @veli`` ama @burak',
      '[@kemal](https://x.test/@kemal) ![@resim](a.png) <https://x.test/@otomatik>',
      '- liste @selin',
      '    ve devamı @selin2',
    ].join('\n');
    expect(extractMentions(text)).toEqual(['ayse', 'burak', 'selin', 'selin2']);
    // positions are kept
    expect(proseOf('a `@x` b').length).toBe('a `@x` b'.length);
  });

  it('an unclosed fence runs to the end', () => {
    expect(extractMentions('@ayse\n```\n@mehmet')).toEqual(['ayse']);
  });

  it('counts different people, not occurrences', () => {
    const many = Array.from({ length: MENTION_LIMIT + 1 }, (_, i) => `@kisi${i}`).join(' ');
    expect(extractMentions(many)).toHaveLength(MENTION_LIMIT + 1);
    expect(extractMentions('@ayse '.repeat(200))).toEqual(['ayse']);
  });
});
