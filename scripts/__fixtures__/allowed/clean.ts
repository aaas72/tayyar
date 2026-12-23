// Fixture: nothing here may be reported by check-forbidden-apis.
import { execFile, spawn } from 'node:child_process';

declare const prisma: { $queryRaw: (s: TemplateStringsArray, ...v: unknown[]) => unknown; exec: () => void };
declare const regex: RegExp;
declare const userInput: string;

// The only allowed way to run a process: argument array, no shell.
spawn('/usr/bin/git', ['--no-pager', 'log', '--end-of-options', userInput], { shell: false });
execFile('/usr/bin/git', ['--version']);

// Tagged template: parameterised by Prisma.
prisma.$queryRaw`SELECT 1 WHERE name = ${userInput}`;

// Unrelated `exec` methods and strings/comments mentioning forbidden APIs.
regex.exec('abc');
prisma.exec();
const docs = 'never call $queryRawUnsafe or child_process.exec, and never use shell: true';
// cp.execSync('ls') in a comment is fine.
const config = { shellPath: '/bin/sh', label: 'shell' };
void docs;
void config;
