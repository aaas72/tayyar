import { z } from 'zod';

/**
 * Password policy (SECURITY_ARCHITECTURE §5.1, NIST SP 800-63B style):
 * length 6-128 (ADR-078), no composition rules, must not contain the username or the
 * e-mail local part, must not be a known common password. Shared by web
 * (instant feedback) and API (the decision).
 */
export const PASSWORD_MIN_LENGTH = 6;
export const PASSWORD_MAX_LENGTH = 128;

/** Shape-only check for request bodies; the full policy needs the user. */
export const PasswordInputSchema = z.string().min(1).max(PASSWORD_MAX_LENGTH);

export type PasswordProblem = 'too_short' | 'too_long' | 'contains_username' | 'common';

/**
 * A short embedded list of common passwords that satisfy the length rule
 * (shorter ones are already rejected), for instant feedback in the web. The
 * API also checks the large offline breach list (ADR-051, ADR-078).
 */
const COMMON_PASSWORDS = new Set([
  '123456',
  '1234567',
  '12345678',
  '123456789',
  '1234567890',
  '654321',
  '111111',
  '000000',
  '123123',
  '121212',
  '112233',
  '123321',
  '666666',
  '777777',
  '888888',
  '999999',
  'qwerty',
  'qwerty1',
  'qwerty12',
  'qwerty123',
  'qwertyuiop',
  'asdfgh',
  'asdfghjkl',
  'zxcvbnm',
  '1q2w3e',
  '1q2w3e4r',
  '1qaz2wsx',
  'abc123',
  'abcdef',
  'password',
  'password1',
  'password12',
  'passw0rd',
  'iloveyou',
  'sifre123',
  'parola',
  'parola123',
  'galatasaray',
  'fenerbahce',
  'besiktas',
  'trabzonspor',
  'istanbul',
  'ankara',
  'turkiye',
  'ataturk',
  'tayyar',
  '123456789012',
  '1234567890123',
  '12345678901234',
  '123456789012345',
  '1234567890qwerty',
  '1q2w3e4r5t6y',
  '1q2w3e4r5t6y7u',
  '1qaz2wsx3edc',
  '1qaz2wsx3edc4rfv',
  'zaq12wsxcde3',
  'qwertyuiop12',
  'qwertyuiop123',
  'qwertyuiopasdf',
  'qwerty123456',
  'qwerty1234567',
  'asdfghjkl123',
  'asdfghjkl1234',
  'zxcvbnm12345',
  'abcdefghijkl',
  'abc123456789',
  'abcd12345678',
  'password1234',
  'password12345',
  'password123456',
  'password123!',
  'password2024',
  'password2025',
  'password2026',
  'passw0rd1234',
  'p@ssw0rd1234',
  'p@ssword1234',
  'iloveyou1234',
  'iloveyou123456',
  'welcome12345',
  'welcome123456',
  'letmein12345',
  'letmein123456',
  'administrator',
  'administrator1',
  'admin1234567',
  'admin123456789',
  'changeme1234',
  'changeme12345',
  'sifre1234567',
  'sifre123456789',
  'parola123456',
  'parola1234567',
  'qwerty12345678',
  'football1234',
  'baseball1234',
  'superman1234',
  'trustno11234',
  'sunshine1234',
  'princess1234',
  'starwars1234',
  'whatever1234',
  'monkey123456',
  'dragon123456',
  'master123456',
  'shadow123456',
  'michael12345',
  'computer1234',
  'internet1234',
  'correcthorsebatterystaple',
  'correct horse battery staple',
  'aaaaaaaaaaaa',
  '000000000000',
  '111111111111',
  '123123123123',
  '121212121212',
  'abcabcabcabc',
  'qweqweqweqwe',
  'galatasaray1905',
  'fenerbahce1907',
  'besiktas1903',
  'trabzonspor1967',
  'istanbul1234',
  'ankara123456',
  'turkiye12345',
  'turkiye1923',
  'mustafakemal',
  'ataturk19381',
]);

const normalise = (value: string) => value.normalize('NFKC').toLowerCase();

/** Returns every policy violation; empty array = acceptable. */
export function passwordProblems(
  password: string,
  user: { username?: string | null } = {},
): PasswordProblem[] {
  const problems: PasswordProblem[] = [];
  // Count code points, so an emoji is one character, as the user sees it.
  const length = [...password].length;
  if (length < PASSWORD_MIN_LENGTH) problems.push('too_short');
  if (length > PASSWORD_MAX_LENGTH) problems.push('too_long');

  const lower = normalise(password);
  const username = user.username ? normalise(user.username) : '';
  if (username.length >= 3 && lower.includes(username)) problems.push('contains_username');
  // The e-mail local part is no longer checked (ADR-078 §4, product owner).

  if (COMMON_PASSWORDS.has(lower) || /^(.)\1+$/u.test(lower)) problems.push('common');
  return problems;
}
