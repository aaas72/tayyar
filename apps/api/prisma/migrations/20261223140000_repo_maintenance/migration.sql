-- Scheduled repository maintenance (GIT_ENGINE_DESIGN §11, ADR-081): the
-- nightly gc and the weekly fsck sample are recorded as maintenance runs, and
-- a damaged repository opens an alert.
ALTER TABLE "maintenance_runs" DROP CONSTRAINT "maintenance_runs_kind_check";
ALTER TABLE "maintenance_runs" ADD CONSTRAINT "maintenance_runs_kind_check"
  CHECK ("kind" IN ('backup', 'restore', 'reconcile', 'audit_verify', 'repo_maintenance', 'repo_fsck'));

ALTER TABLE "system_alerts" DROP CONSTRAINT "system_alerts_kind_check";
ALTER TABLE "system_alerts" ADD CONSTRAINT "system_alerts_kind_check"
  CHECK ("kind" IN ('storage', 'write_freeze', 'backup', 'audit_chain', 'email_failed', 'reconcile', 'ci_runner', 'repo_integrity'));
