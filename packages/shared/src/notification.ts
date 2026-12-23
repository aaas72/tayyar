import { z } from 'zod';
import { LocaleSchema } from './locale.js';

export const NOTIFICATION_PAGE_SIZE = 25;

export const NotificationTypeSchema = z.enum([
  'pull_request.review_requested',
  'pull_request.commented',
  'pull_request.merged',
  'pull_request.closed',
  'pull_request.approved',
  'pull_request.changes_requested',
  'pull_request.reviewed',
  /** someone wrote @you in the pull request, a comment or a review (ADR-070) */
  'pull_request.mentioned',
  'issue.assigned',
  'issue.commented',
  'issue.closed',
  'issue.reopened',
  /** someone wrote @you in the issue or a comment (ADR-070) */
  'issue.mentioned',
  /** a CI run ended with a failure or an error (ADR-060 §13) */
  'ci.run_failed',
  /** new high or critical dependency alerts in a repository (ADR-074 §8) */
  'repository.security_alert',
]);
export type NotificationType = z.infer<typeof NotificationTypeSchema>;

export const NotificationListQuerySchema = z.object({
  filter: z.enum(['unread', 'all']).default('unread'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

/**
 * ADR-042 §11, ADR-058 §9. Repository path and title are current values;
 * `actor` is the username at the time. Only notifications for repositories
 * the user can still read are listed or counted.
 */
export const NotificationSchema = z.object({
  id: z.string(),
  type: NotificationTypeSchema,
  /** "namespace/repo" */
  repository: z.string(),
  /**
   * the pull request, issue or CI run (number = run number, title = commit
   * subject) the notification is about; security: number = new alerts,
   * title = the packages
   */
  subject: z.object({ kind: z.enum(['pull_request', 'issue', 'ci_run', 'security']), number: z.number().int(), title: z.string() }),
  actor: z.string(),
  readAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Notification = z.infer<typeof NotificationSchema>;

export const NotificationListSchema = z.object({
  items: z.array(NotificationSchema),
  page: z.number().int(),
  pageSize: z.number().int(),
  total: z.number().int(),
});
export type NotificationList = z.infer<typeof NotificationListSchema>;

export const NotificationCountSchema = z.object({ unread: z.number().int() });
export type NotificationCount = z.infer<typeof NotificationCountSchema>;

/** Ayarlar → Bildirimler (ADR-048 §6). */
export const USER_PREFERENCES_PATH = '/api/v1/user/preferences';
export const UserPreferencesSchema = z.object({
  emailNotifications: z.boolean(),
  /** e-mail for mentions too (ADR-070 §7); the bell always gets them, and no e-mail goes while emailNotifications is off */
  emailMentions: z.boolean(),
  /** false while the server has no e-mail; the setting then has no effect */
  emailAvailable: z.boolean(),
  /** interface language (ADR-084); null = the installation's default */
  locale: LocaleSchema.nullable(),
});
export type UserPreferences = z.infer<typeof UserPreferencesSchema>;
export const UpdateUserPreferencesSchema = z
  .strictObject({ emailNotifications: z.boolean().optional(), emailMentions: z.boolean().optional(), locale: LocaleSchema.optional() })
  .refine((v) => v.emailNotifications !== undefined || v.emailMentions !== undefined || v.locale !== undefined, 'At least one setting is required.');
export type UpdateUserPreferences = z.infer<typeof UpdateUserPreferencesSchema>;

