-- Phase 12 (ADR-060): alert when CI jobs wait and no runner is online.
ALTER TABLE "system_alerts" DROP CONSTRAINT "system_alerts_kind_check";
ALTER TABLE "system_alerts" ADD CONSTRAINT "system_alerts_kind_check"
  CHECK ("kind" IN ('storage', 'write_freeze', 'backup', 'audit_chain', 'email_failed', 'reconcile', 'ci_runner'));
