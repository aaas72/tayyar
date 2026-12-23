-- Phase 22 (ADR-074): dependency security alerts. OSV advisories per
-- ecosystem (replaced as a whole on import) and where they came from; the
-- packages of each repository's default branch, the scan queue, and alerts
-- with their life cycle. A notification type for new high/critical alerts.

-- CreateEnum
CREATE TYPE "DependencyScanState" AS ENUM ('QUEUED', 'RUNNING', 'READY', 'FAILED');

-- CreateTable
CREATE TABLE "security_advisories" (
    "ecosystem" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "aliases" TEXT[],
    "summary" TEXT NOT NULL DEFAULT '',
    "severity" TEXT NOT NULL,
    "malicious" BOOLEAN NOT NULL DEFAULT false,
    "published_at" TIMESTAMPTZ(6),
    "modified_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "security_advisories_pkey" PRIMARY KEY ("ecosystem","id")
);

-- CreateTable
CREATE TABLE "security_advisory_packages" (
    "id" BIGSERIAL NOT NULL,
    "ecosystem" TEXT NOT NULL,
    "advisory_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "ranges" JSONB NOT NULL DEFAULT '[]',
    "versions" TEXT[],

    CONSTRAINT "security_advisory_packages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "advisory_sources" (
    "ecosystem" TEXT NOT NULL,
    "source" TEXT,
    "etag" TEXT,
    "last_modified" TEXT,
    "imported_at" TIMESTAMPTZ(6),
    "imported_by_id" UUID,
    "advisory_count" INTEGER NOT NULL DEFAULT 0,
    "last_attempt_at" TIMESTAMPTZ(6),
    "last_error" TEXT,

    CONSTRAINT "advisory_sources_pkey" PRIMARY KEY ("ecosystem")
);

-- CreateTable
CREATE TABLE "repository_dependencies" (
    "id" BIGSERIAL NOT NULL,
    "repository_id" UUID NOT NULL,
    "manifest_path" TEXT NOT NULL,
    "ecosystem" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "version" TEXT NOT NULL,

    CONSTRAINT "repository_dependencies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dependency_scan_repos" (
    "repository_id" UUID NOT NULL,
    "state" "DependencyScanState" NOT NULL DEFAULT 'QUEUED',
    "queued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leased_until" TIMESTAMPTZ(6),
    "scanned_at" TIMESTAMPTZ(6),
    "commit_sha" TEXT,
    "manifests" JSONB NOT NULL DEFAULT '[]',
    "error" TEXT,

    CONSTRAINT "dependency_scan_repos_pkey" PRIMARY KEY ("repository_id")
);

-- CreateTable
CREATE TABLE "security_alerts" (
    "id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "ecosystem" TEXT NOT NULL,
    "advisory_id" TEXT NOT NULL,
    "package_name" TEXT NOT NULL,
    "versions" TEXT NOT NULL,
    "fixed_version" TEXT,
    "manifest_path" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'open',
    "dismissed_reason" TEXT,
    "dismissed_note" TEXT,
    "dismissed_by_id" UUID,
    "dismissed_at" TIMESTAMPTZ(6),
    "fixed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "security_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "security_advisory_packages_ecosystem_name_idx" ON "security_advisory_packages"("ecosystem", "name");

-- CreateIndex
CREATE INDEX "security_advisory_packages_ecosystem_advisory_id_idx" ON "security_advisory_packages"("ecosystem", "advisory_id");

-- CreateIndex
CREATE INDEX "repository_dependencies_repository_id_idx" ON "repository_dependencies"("repository_id");

-- CreateIndex
CREATE INDEX "repository_dependencies_ecosystem_name_idx" ON "repository_dependencies"("ecosystem", "name");

-- CreateIndex
CREATE INDEX "dependency_scan_repos_state_queued_at_idx" ON "dependency_scan_repos"("state", "queued_at");

-- CreateIndex
CREATE INDEX "security_alerts_repository_id_state_idx" ON "security_alerts"("repository_id", "state");

-- CreateIndex
CREATE INDEX "security_alerts_state_severity_idx" ON "security_alerts"("state", "severity");

-- CreateIndex
CREATE INDEX "security_alerts_dismissed_by_id_idx" ON "security_alerts"("dismissed_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "security_alerts_repository_id_advisory_id_package_name_mani_key" ON "security_alerts"("repository_id", "advisory_id", "package_name", "manifest_path");

-- AddForeignKey
ALTER TABLE "security_advisory_packages" ADD CONSTRAINT "security_advisory_packages_ecosystem_advisory_id_fkey" FOREIGN KEY ("ecosystem", "advisory_id") REFERENCES "security_advisories"("ecosystem", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "advisory_sources" ADD CONSTRAINT "advisory_sources_imported_by_id_fkey" FOREIGN KEY ("imported_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repository_dependencies" ADD CONSTRAINT "repository_dependencies_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dependency_scan_repos" ADD CONSTRAINT "dependency_scan_repos_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "security_alerts" ADD CONSTRAINT "security_alerts_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "security_alerts" ADD CONSTRAINT "security_alerts_dismissed_by_id_fkey" FOREIGN KEY ("dismissed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "security_advisories"
  ADD CONSTRAINT "security_advisories_ecosystem" CHECK ("ecosystem" IN ('npm', 'PyPI')),
  ADD CONSTRAINT "security_advisories_severity" CHECK ("severity" IN ('critical', 'high', 'moderate', 'low', 'unknown')),
  ADD CONSTRAINT "security_advisories_id" CHECK (char_length("id") BETWEEN 1 AND 200),
  ADD CONSTRAINT "security_advisories_summary" CHECK (char_length("summary") <= 500),
  ADD CONSTRAINT "security_advisories_aliases" CHECK (cardinality("aliases") <= 20);

ALTER TABLE "security_advisory_packages"
  ADD CONSTRAINT "security_advisory_packages_name" CHECK (char_length("name") BETWEEN 1 AND 214);

ALTER TABLE "advisory_sources"
  ADD CONSTRAINT "advisory_sources_ecosystem" CHECK ("ecosystem" IN ('npm', 'PyPI')),
  ADD CONSTRAINT "advisory_sources_source" CHECK ("source" IS NULL OR "source" IN ('online', 'upload', 'cli')),
  ADD CONSTRAINT "advisory_sources_last_error" CHECK (char_length("last_error") <= 500);

ALTER TABLE "repository_dependencies"
  ADD CONSTRAINT "repository_dependencies_ecosystem" CHECK ("ecosystem" IN ('npm', 'PyPI')),
  ADD CONSTRAINT "repository_dependencies_name" CHECK (char_length("name") BETWEEN 1 AND 214),
  ADD CONSTRAINT "repository_dependencies_version" CHECK (char_length("version") BETWEEN 1 AND 128);

ALTER TABLE "dependency_scan_repos"
  ADD CONSTRAINT "dependency_scan_repos_error" CHECK (char_length("error") <= 500);

ALTER TABLE "security_alerts"
  ADD CONSTRAINT "security_alerts_ecosystem" CHECK ("ecosystem" IN ('npm', 'PyPI')),
  ADD CONSTRAINT "security_alerts_severity" CHECK ("severity" IN ('critical', 'high', 'moderate', 'low', 'unknown')),
  ADD CONSTRAINT "security_alerts_state" CHECK ("state" IN ('open', 'fixed', 'dismissed')),
  ADD CONSTRAINT "security_alerts_dismissed_reason" CHECK ("dismissed_reason" IS NULL OR "dismissed_reason" IN ('not_used', 'risk_accepted', 'false_positive', 'no_fix')),
  ADD CONSTRAINT "security_alerts_dismissed_note" CHECK (char_length("dismissed_note") <= 500),
  -- a dismissed alert says why, who and when; the others say nothing of it
  ADD CONSTRAINT "security_alerts_dismissed" CHECK (
    ("state" = 'dismissed') = ("dismissed_reason" IS NOT NULL AND "dismissed_by_id" IS NOT NULL AND "dismissed_at" IS NOT NULL)
    AND ("state" = 'dismissed' OR "dismissed_note" IS NULL)),
  ADD CONSTRAINT "security_alerts_fixed" CHECK (("state" = 'fixed') = ("fixed_at" IS NOT NULL));

ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type";
ALTER TABLE "notifications"
  ADD CONSTRAINT "notifications_type"
    CHECK ("type" IN ('pull_request.review_requested', 'pull_request.commented',
                      'pull_request.merged', 'pull_request.closed',
                      'pull_request.approved', 'pull_request.changes_requested', 'pull_request.reviewed',
                      'pull_request.mentioned',
                      'issue.assigned', 'issue.commented', 'issue.closed', 'issue.reopened',
                      'issue.mentioned',
                      'ci.run_failed',
                      'repository.security_alert'));

INSERT INTO "advisory_sources" ("ecosystem") VALUES ('npm'), ('PyPI');
