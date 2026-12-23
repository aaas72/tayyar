// Fixture: every line marked "VIOLATION" must be reported by check-forbidden-apis.
// This directory is skipped by the default scan.
import { exec, execSync as run } from 'node:child_process'; // VIOLATION x2
import * as cp from 'child_process';
import cpDefault from 'node:child_process';
import { spawn } from 'node:child_process';

declare const prisma: Record<string, (...a: unknown[]) => unknown>;
declare const userInput: string;
declare const shell: boolean;

exec(`git log ${userInput}`);
run('ls');
cp.exec('ls'); // VIOLATION
cpDefault['execSync']('ls'); // VIOLATION
require('child_process').exec('ls'); // VIOLATION
const { exec: aliased } = require('node:child_process'); // VIOLATION
spawn('git', ['status'], { shell: true }); // VIOLATION
spawn('git', ['status'], { shell: '/bin/sh' }); // VIOLATION
spawn('git', ['status'], { shell }); // VIOLATION
prisma.$queryRawUnsafe(`SELECT * FROM users WHERE name = '${userInput}'`); // VIOLATION
prisma['$executeRawUnsafe']('DELETE FROM users'); // VIOLATION

void aliased;
