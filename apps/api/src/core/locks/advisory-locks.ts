/**
 * Every single-key PostgreSQL advisory lock of the platform, in one place so
 * that two jobs never share a key by accident (one would silently skip or
 * wait for the other). `advisory-locks.spec.ts` checks the values are unique
 * and that the keys written into migrations are listed here.
 *
 * Two-key locks (`pg_advisory_xact_lock(int4, int4)`) live in a separate key
 * space: 7_302_101 + hashtext(user id) serialises "forgot password" per account.
 * Per-repository locks use `hashtextextended(repository id, 0)`.
 */
export const ADVISORY_LOCKS = {
  cleanupSessions: 7_301_001,
  cleanupResetTokens: 7_301_002,
  cleanupAdminAccessMarks: 7_301_003,
  cleanupNotifications: 7_301_004,
  cleanupEmailOutbox: 7_301_005,
  repositoryTrashPurge: 7_301_006,
  /** CI: lost runners, timeouts, archived repositories (ADR-060 §4) */
  ciSweep: 7_301_007,
  /** CI: runs older than their retention (ADR-060 §12) */
  cleanupCiRuns: 7_301_008,
  /** CI: log chunks older than their retention (ADR-060 §12) */
  cleanupCiLogs: 7_301_009,
  /** Pages: login codes and site logins past their end (ADR-066 §4) */
  cleanupPagesLogins: 7_301_010,
  /** Taken inside audit_seal() (migrations 20261206220000, 20261206230000); never change. */
  auditSeal: 7_302_001,
  adminCreate: 7_302_002,
  mfaRekey: 7_302_003,
  reconcile: 7_302_201,
  /** nightly gc and weekly fsck share it: one of them at a time (ADR-081) */
  repoMaintenance: 7_302_202,
  alerts: 7_302_301,
  /** one advisory import at a time, API and CLI together (ADR-074 §2) */
  advisoryImport: 7_302_401,
} as const;
