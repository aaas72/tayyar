import { z } from 'zod';

/**
 * Usernames (ADR-024, Phase 2 decision 3): 3-32 chars, lower-case ASCII
 * letters, digits and single inner hyphens. The database enforces the same
 * rule with a CHECK constraint (users_username_format).
 */
export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;

/**
 * Names that would collide with routes or look official. Namespaces share
 * one URL space (ADR-025), so Phase 3 project paths use the same list.
 */
export const RESERVED_NAMES = new Set([
  '_next',
  'about',
  'admin',
  'administrator',
  'api',
  'app',
  'assets',
  'audit',
  'auth',
  'dashboard',
  'tayyar',
  'explore',
  'forgot-password',
  'git',
  'health',
  'help',
  'internal',
  'login',
  'logout',
  'mfa-setup',
  'new',
  'notifications',
  'null',
  'pages',
  'pages-auth',
  'projects',
  'raw',
  'repos',
  'root',
  'search',
  'security',
  'settings',
  'setup',
  'setup-password',
  'signin',
  'signup',
  'static',
  'support',
  'system',
  'undefined',
  'users',
]);

export const UsernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(USERNAME_PATTERN, 'username_invalid')
  .refine((v) => !v.includes('--'), 'username_double_hyphen')
  .refine((v) => !RESERVED_NAMES.has(v), 'username_reserved');

/** Stored lower-case (users_email_lowercase CHECK). */
export const EmailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const DisplayNameSchema = z.string().trim().min(1).max(100);
