-- Phase 12: built-in CI (ADR-060, DATABASE_DESIGN §2.6).
-- CreateEnum
CREATE TYPE "CiState" AS ENUM ('QUEUED', 'RUNNING', 'SUCCESS', 'FAILURE', 'ERROR', 'CANCELLED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "CiEvent" AS ENUM ('PUSH', 'PULL_REQUEST', 'RERUN');

-- CreateEnum
CREATE TYPE "CommitStatusState" AS ENUM ('PENDING', 'SUCCESS', 'FAILURE', 'ERROR');

-- AlterTable
ALTER TABLE "notifications" ADD COLUMN     "ci_run_id" UUID;

-- AlterTable
ALTER TABLE "protected_branches" ADD COLUMN     "required_status_checks" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "repositories" ADD COLUMN     "next_ci_run_number" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "ci_runs" (
    "id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "sha" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "event" "CiEvent" NOT NULL,
    "pull_request_id" UUID,
    "triggered_by_id" UUID NOT NULL,
    "state" "CiState" NOT NULL DEFAULT 'QUEUED',
    "config_error" TEXT,
    "rerun_of_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(6),
    "finished_at" TIMESTAMPTZ(6),

    CONSTRAINT "ci_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ci_jobs" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "image" TEXT NOT NULL,
    "env" JSONB NOT NULL DEFAULT '{}',
    "timeout_minutes" INTEGER NOT NULL,
    "state" "CiState" NOT NULL DEFAULT 'QUEUED',
    "lease_token_hash" BYTEA,
    "leased_until" TIMESTAMPTZ(6),
    "runner_name" TEXT,
    "cancel_requested" BOOLEAN NOT NULL DEFAULT false,
    "log_bytes" INTEGER NOT NULL DEFAULT 0,
    "log_truncated" BOOLEAN NOT NULL DEFAULT false,
    "error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(6),
    "finished_at" TIMESTAMPTZ(6),

    CONSTRAINT "ci_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ci_steps" (
    "job_id" UUID NOT NULL,
    "index" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "script" TEXT NOT NULL,
    "state" "CiState" NOT NULL DEFAULT 'QUEUED',
    "exit_code" INTEGER,
    "started_at" TIMESTAMPTZ(6),
    "finished_at" TIMESTAMPTZ(6),

    CONSTRAINT "ci_steps_pkey" PRIMARY KEY ("job_id","index")
);

-- CreateTable
CREATE TABLE "ci_log_chunks" (
    "job_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "step_index" INTEGER,
    "content" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ci_log_chunks_pkey" PRIMARY KEY ("job_id","seq")
);

-- CreateTable
CREATE TABLE "ci_secrets" (
    "id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "ciphertext" BYTEA NOT NULL,
    "key_id" TEXT NOT NULL,
    "updated_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ci_secrets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ci_allowed_images" (
    "id" UUID NOT NULL,
    "pattern" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ci_allowed_images_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ci_runners" (
    "name" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "max_jobs" INTEGER NOT NULL,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ci_runners_pkey" PRIMARY KEY ("name")
);

-- CreateTable
CREATE TABLE "commit_statuses" (
    "id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "sha" TEXT NOT NULL,
    "context" TEXT NOT NULL,
    "state" "CommitStatusState" NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "target_url" TEXT,
    "ci_job_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commit_statuses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ci_runs_repository_id_created_at_idx" ON "ci_runs"("repository_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "ci_runs_repository_id_sha_idx" ON "ci_runs"("repository_id", "sha");

-- CreateIndex
CREATE INDEX "ci_runs_repository_id_branch_state_idx" ON "ci_runs"("repository_id", "branch", "state");

-- CreateIndex
CREATE INDEX "ci_runs_pull_request_id_idx" ON "ci_runs"("pull_request_id");

-- CreateIndex
CREATE INDEX "ci_runs_triggered_by_id_idx" ON "ci_runs"("triggered_by_id");

-- CreateIndex
CREATE INDEX "ci_runs_rerun_of_id_idx" ON "ci_runs"("rerun_of_id");

-- CreateIndex
CREATE INDEX "ci_runs_created_at_idx" ON "ci_runs"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "ci_runs_repository_id_number_key" ON "ci_runs"("repository_id", "number");

-- CreateIndex
CREATE INDEX "ci_jobs_state_created_at_idx" ON "ci_jobs"("state", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "ci_jobs_run_id_name_key" ON "ci_jobs"("run_id", "name");

-- CreateIndex
CREATE INDEX "ci_log_chunks_created_at_idx" ON "ci_log_chunks"("created_at");

-- CreateIndex
CREATE INDEX "ci_secrets_updated_by_id_idx" ON "ci_secrets"("updated_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "ci_secrets_repository_id_name_key" ON "ci_secrets"("repository_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "ci_allowed_images_pattern_key" ON "ci_allowed_images"("pattern");

-- CreateIndex
CREATE INDEX "ci_allowed_images_created_by_id_idx" ON "ci_allowed_images"("created_by_id");

-- CreateIndex
CREATE INDEX "commit_statuses_repository_id_sha_context_created_at_idx" ON "commit_statuses"("repository_id", "sha", "context", "created_at" DESC);

-- CreateIndex
CREATE INDEX "commit_statuses_ci_job_id_idx" ON "commit_statuses"("ci_job_id");

-- CreateIndex
CREATE INDEX "notifications_ci_run_id_idx" ON "notifications"("ci_run_id");

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_ci_run_id_fkey" FOREIGN KEY ("ci_run_id") REFERENCES "ci_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ci_runs" ADD CONSTRAINT "ci_runs_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ci_runs" ADD CONSTRAINT "ci_runs_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "pull_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ci_runs" ADD CONSTRAINT "ci_runs_triggered_by_id_fkey" FOREIGN KEY ("triggered_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ci_runs" ADD CONSTRAINT "ci_runs_rerun_of_id_fkey" FOREIGN KEY ("rerun_of_id") REFERENCES "ci_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ci_jobs" ADD CONSTRAINT "ci_jobs_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "ci_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ci_steps" ADD CONSTRAINT "ci_steps_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "ci_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ci_log_chunks" ADD CONSTRAINT "ci_log_chunks_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "ci_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ci_secrets" ADD CONSTRAINT "ci_secrets_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ci_secrets" ADD CONSTRAINT "ci_secrets_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ci_allowed_images" ADD CONSTRAINT "ci_allowed_images_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commit_statuses" ADD CONSTRAINT "commit_statuses_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commit_statuses" ADD CONSTRAINT "commit_statuses_ci_job_id_fkey" FOREIGN KEY ("ci_job_id") REFERENCES "ci_jobs"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Hand-written part (DATABASE_DESIGN §5): CHECK constraints are not part of
-- Prisma's drift model. Limits from ADR-060 §2, §8, §9, §12 (the same as
-- @tayyar/shared ci.ts).
-- ---------------------------------------------------------------------------

ALTER TABLE "repositories"
  ADD CONSTRAINT "repositories_next_ci_run_number" CHECK ("next_ci_run_number" >= 1);

ALTER TABLE "protected_branches"
  ADD CONSTRAINT "protected_branches_required_status_checks"
    CHECK ("required_status_checks" IS NOT NULL AND cardinality("required_status_checks") <= 20);

ALTER TABLE "ci_runs"
  ADD CONSTRAINT "ci_runs_number_positive" CHECK ("number" >= 1),
  ADD CONSTRAINT "ci_runs_sha_format" CHECK ("sha" ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
  ADD CONSTRAINT "ci_runs_branch_length" CHECK (length("branch") BETWEEN 1 AND 255),
  ADD CONSTRAINT "ci_runs_config_error_length" CHECK (length("config_error") <= 2000),
  -- A finished run knows when; a queued or running one does not.
  ADD CONSTRAINT "ci_runs_finished" CHECK (("state" IN ('QUEUED', 'RUNNING')) = ("finished_at" IS NULL)),
  ADD CONSTRAINT "ci_runs_state" CHECK ("state" <> 'SKIPPED');

ALTER TABLE "ci_jobs"
  ADD CONSTRAINT "ci_jobs_name_format" CHECK ("name" ~ '^[A-Za-z0-9_-]{1,64}$'),
  ADD CONSTRAINT "ci_jobs_image_length" CHECK (length("image") BETWEEN 1 AND 255),
  ADD CONSTRAINT "ci_jobs_timeout" CHECK ("timeout_minutes" BETWEEN 1 AND 60),
  ADD CONSTRAINT "ci_jobs_env_object" CHECK (jsonb_typeof("env") = 'object'),
  ADD CONSTRAINT "ci_jobs_log_bytes" CHECK ("log_bytes" >= 0),
  ADD CONSTRAINT "ci_jobs_error_length" CHECK (length("error") <= 500),
  ADD CONSTRAINT "ci_jobs_runner_name" CHECK ("runner_name" ~ '^[A-Za-z0-9._-]{1,64}$'),
  ADD CONSTRAINT "ci_jobs_finished" CHECK (("state" IN ('QUEUED', 'RUNNING')) = ("finished_at" IS NULL)),
  ADD CONSTRAINT "ci_jobs_state" CHECK ("state" <> 'SKIPPED'),
  -- Only a running job is leased.
  ADD CONSTRAINT "ci_jobs_lease" CHECK ("state" = 'RUNNING' OR ("lease_token_hash" IS NULL AND "leased_until" IS NULL));

ALTER TABLE "ci_steps"
  ADD CONSTRAINT "ci_steps_index" CHECK ("index" BETWEEN 0 AND 29),
  ADD CONSTRAINT "ci_steps_name_length" CHECK (length("name") BETWEEN 1 AND 100),
  ADD CONSTRAINT "ci_steps_script_size" CHECK (octet_length("script") BETWEEN 1 AND 16384);

ALTER TABLE "ci_log_chunks"
  ADD CONSTRAINT "ci_log_chunks_seq" CHECK ("seq" >= 0),
  ADD CONSTRAINT "ci_log_chunks_content_size" CHECK (octet_length("content") <= 65536);

ALTER TABLE "ci_secrets"
  ADD CONSTRAINT "ci_secrets_name_format" CHECK ("name" ~ '^[A-Z_][A-Z0-9_]{0,63}$'),
  ADD CONSTRAINT "ci_secrets_key_id_length" CHECK (length("key_id") BETWEEN 1 AND 64);

ALTER TABLE "ci_allowed_images"
  ADD CONSTRAINT "ci_allowed_images_pattern_length" CHECK (length("pattern") BETWEEN 1 AND 255),
  ADD CONSTRAINT "ci_allowed_images_note_length" CHECK (length("note") <= 200);

ALTER TABLE "ci_runners"
  ADD CONSTRAINT "ci_runners_name_format" CHECK ("name" ~ '^[A-Za-z0-9._-]{1,64}$'),
  ADD CONSTRAINT "ci_runners_version_length" CHECK (length("version") BETWEEN 1 AND 64),
  ADD CONSTRAINT "ci_runners_max_jobs" CHECK ("max_jobs" BETWEEN 1 AND 64);

ALTER TABLE "commit_statuses"
  ADD CONSTRAINT "commit_statuses_sha_format" CHECK ("sha" ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
  ADD CONSTRAINT "commit_statuses_context_length" CHECK (length("context") BETWEEN 1 AND 100),
  ADD CONSTRAINT "commit_statuses_description_length" CHECK (length("description") <= 140),
  ADD CONSTRAINT "commit_statuses_target_url"
    CHECK ("target_url" IS NULL OR (length("target_url") <= 2048 AND "target_url" ~ '^(https?://|/)'));

ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type";
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_one_subject";
ALTER TABLE "notifications"
  ADD CONSTRAINT "notifications_type"
    CHECK ("type" IN ('pull_request.review_requested', 'pull_request.commented',
                      'pull_request.merged', 'pull_request.closed',
                      'pull_request.approved', 'pull_request.changes_requested', 'pull_request.reviewed',
                      'issue.assigned', 'issue.commented', 'issue.closed', 'issue.reopened',
                      'ci.run_failed')),
  ADD CONSTRAINT "notifications_ci_run_has_repository"
    CHECK ("ci_run_id" IS NULL OR "repository_id" IS NOT NULL),
  ADD CONSTRAINT "notifications_one_subject"
    CHECK (num_nonnulls("pull_request_id", "issue_id", "ci_run_id") <= 1);

-- Images allowed on a new installation (ADR-060 §7; CI_DEFAULT_IMAGE_PATTERNS).
INSERT INTO "ci_allowed_images" ("id", "pattern", "note") VALUES
  (uuidv7(), 'node:20*', 'Node.js 20 (varsayılan)'),
  (uuidv7(), 'node:22*', 'Node.js 22 (varsayılan)'),
  (uuidv7(), 'node:24*', 'Node.js 24 (varsayılan)'),
  (uuidv7(), 'python:3.12*', 'Python 3.12 (varsayılan)'),
  (uuidv7(), 'python:3.13*', 'Python 3.13 (varsayılan)');
