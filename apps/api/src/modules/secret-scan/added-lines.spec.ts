import { addedLines } from './added-lines.js';

const C1 = 'a'.repeat(40);
const M = 'b'.repeat(40);

describe('addedLines', () => {
  it('reads added lines of ordinary commits with their new line numbers', () => {
    const out = [`\0${C1}`, '', 'diff --git a/x.txt b/x.txt', '--- a/x.txt', '+++ b/x.txt', '@@ -1 +1,2 @@', '-old', '+new one', '+new two', ''].join('\n');
    expect([...addedLines(out)]).toEqual([
      { commit: C1, path: 'x.txt', line: 1, text: 'new one' },
      { commit: C1, path: 'x.txt', line: 2, text: 'new two' },
    ]);
  });

  it('in a merge only lines new against every parent count (what the merge itself wrote)', () => {
    // combined diff as `git log -p --cc -U0` prints a resolved conflict
    const out = [
      `\0${M}`,
      '',
      'diff --cc conf.env',
      'index 1111111,2222222..3333333',
      '--- a/conf.env',
      '+++ b/conf.env',
      '@@@ -1,1 -1,1 +1,3 @@@',
      '- from main',
      ' -from side',
      ' +from main',
      '+ from side',
      '++written in the merge',
      '',
    ].join('\n');
    expect([...addedLines(out)]).toEqual([{ commit: M, path: 'conf.env', line: 3, text: 'written in the merge' }]);
  });

  it('octopus merges have one column per parent', () => {
    const out = [`\0${M}`, 'diff --cc f', '--- a/f', '+++ b/f', '@@@@ -1 -1 -1 +1,2 @@@@', '  +kept from the third', '+++brand new', ''].join('\n');
    expect([...addedLines(out)]).toEqual([{ commit: M, path: 'f', line: 2, text: 'brand new' }]);
  });
});
