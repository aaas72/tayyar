-- Phase 10 (ADR-056 §7): built-in alerts. One row per alert episode: opened
-- when a condition starts, resolved when it ends. At most one open row per
-- kind (partial unique index; Prisma cannot express it).

-- CreateTable
CREATE TABLE "system_alerts" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "opened_at" TIMESTAMPTZ(6) NOT NULL,
    "resolved_at" TIMESTAMPTZ(6),
    "last_notified_at" TIMESTAMPTZ(6) NOT NULL,
    "details" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "system_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "system_alerts_opened_at_idx" ON "system_alerts"("opened_at" DESC);

CREATE UNIQUE INDEX "system_alerts_open_kind_key" ON "system_alerts"("kind") WHERE "resolved_at" IS NULL;

ALTER TABLE "system_alerts" ADD CONSTRAINT "system_alerts_kind_check"
  CHECK ("kind" IN ('storage', 'write_freeze', 'backup', 'audit_chain', 'email_failed', 'reconcile'));
ALTER TABLE "system_alerts" ADD CONSTRAINT "system_alerts_severity_check"
  CHECK ("severity" IN ('warning', 'critical'));
ALTER TABLE "system_alerts" ADD CONSTRAINT "system_alerts_resolved_check"
  CHECK ("resolved_at" IS NULL OR "resolved_at" >= "opened_at");
