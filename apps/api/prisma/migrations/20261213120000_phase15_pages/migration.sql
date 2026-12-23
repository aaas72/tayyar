-- Phase 15: Pages (ADR-066, DATABASE_DESIGN §2.7).
-- CreateEnum
CREATE TYPE "PagesSource" AS ENUM ('BRANCH', 'CI');

-- CreateEnum
CREATE TYPE "PagesVisibility" AS ENUM ('REPOSITORY', 'INTERNAL');

-- CreateEnum
CREATE TYPE "PagesBuildState" AS ENUM ('QUEUED', 'RUNNING', 'READY', 'FAILED', 'EXPIRED');

-- AlterTable
ALTER TABLE "ci_jobs" ADD COLUMN     "pages_path" TEXT;

-- CreateTable
CREATE TABLE "pages_sites" (
    "id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "source" "PagesSource" NOT NULL,
    "branch" TEXT NOT NULL,
    "folder" TEXT NOT NULL DEFAULT '',
    "visibility" "PagesVisibility" NOT NULL DEFAULT 'REPOSITORY',
    "spa" BOOLEAN NOT NULL DEFAULT false,
    "previews_enabled" BOOLEAN NOT NULL DEFAULT true,
    "live_build_id" UUID,
    "suspended_at" TIMESTAMPTZ(6),
    "suspended_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "pages_sites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pages_builds" (
    "id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "sha" TEXT NOT NULL,
    "source" "PagesSource" NOT NULL,
    "folder" TEXT NOT NULL DEFAULT '',
    "state" "PagesBuildState" NOT NULL DEFAULT 'QUEUED',
    "error" TEXT,
    "bytes" BIGINT,
    "files" INTEGER,
    "ci_job_id" UUID,
    "leased_until" TIMESTAMPTZ(6),
    "published_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(6),
    "finished_at" TIMESTAMPTZ(6),

    CONSTRAINT "pages_builds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pages_previews" (
    "id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "pull_request_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "head_sha" TEXT NOT NULL,
    "build_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "pages_previews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pages_auth_codes" (
    "id" UUID NOT NULL,
    "code_hash" BYTEA NOT NULL,
    "site_id" UUID NOT NULL,
    "preview" INTEGER,
    "user_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "path" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pages_auth_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pages_sessions" (
    "id" UUID NOT NULL,
    "token_hash" BYTEA NOT NULL,
    "site_id" UUID NOT NULL,
    "preview" INTEGER,
    "user_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pages_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pages_sites_repository_id_key" ON "pages_sites"("repository_id");

-- CreateIndex
CREATE UNIQUE INDEX "pages_sites_label_key" ON "pages_sites"("label");

-- CreateIndex
CREATE UNIQUE INDEX "pages_sites_live_build_id_key" ON "pages_sites"("live_build_id");

-- CreateIndex
CREATE INDEX "pages_builds_state_created_at_idx" ON "pages_builds"("state", "created_at");

-- CreateIndex
CREATE INDEX "pages_builds_site_id_created_at_idx" ON "pages_builds"("site_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "pages_builds_site_id_published_at_idx" ON "pages_builds"("site_id", "published_at" DESC);

-- CreateIndex
CREATE INDEX "pages_builds_ci_job_id_idx" ON "pages_builds"("ci_job_id");

-- CreateIndex
CREATE UNIQUE INDEX "pages_builds_site_id_sha_source_folder_key" ON "pages_builds"("site_id", "sha", "source", "folder");

-- CreateIndex
CREATE UNIQUE INDEX "pages_previews_pull_request_id_key" ON "pages_previews"("pull_request_id");

-- CreateIndex
CREATE INDEX "pages_previews_build_id_idx" ON "pages_previews"("build_id");

-- CreateIndex
CREATE UNIQUE INDEX "pages_previews_site_id_number_key" ON "pages_previews"("site_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "pages_auth_codes_code_hash_key" ON "pages_auth_codes"("code_hash");

-- CreateIndex
CREATE INDEX "pages_auth_codes_site_id_idx" ON "pages_auth_codes"("site_id");

-- CreateIndex
CREATE INDEX "pages_auth_codes_user_id_idx" ON "pages_auth_codes"("user_id");

-- CreateIndex
CREATE INDEX "pages_auth_codes_session_id_idx" ON "pages_auth_codes"("session_id");

-- CreateIndex
CREATE INDEX "pages_auth_codes_expires_at_idx" ON "pages_auth_codes"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "pages_sessions_token_hash_key" ON "pages_sessions"("token_hash");

-- CreateIndex
CREATE INDEX "pages_sessions_site_id_idx" ON "pages_sessions"("site_id");

-- CreateIndex
CREATE INDEX "pages_sessions_user_id_idx" ON "pages_sessions"("user_id");

-- CreateIndex
CREATE INDEX "pages_sessions_session_id_idx" ON "pages_sessions"("session_id");

-- CreateIndex
CREATE INDEX "pages_sessions_expires_at_idx" ON "pages_sessions"("expires_at");

-- AddForeignKey
ALTER TABLE "pages_sites" ADD CONSTRAINT "pages_sites_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pages_sites" ADD CONSTRAINT "pages_sites_live_build_id_fkey" FOREIGN KEY ("live_build_id") REFERENCES "pages_builds"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pages_builds" ADD CONSTRAINT "pages_builds_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "pages_sites"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pages_builds" ADD CONSTRAINT "pages_builds_ci_job_id_fkey" FOREIGN KEY ("ci_job_id") REFERENCES "ci_jobs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pages_previews" ADD CONSTRAINT "pages_previews_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "pages_sites"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pages_previews" ADD CONSTRAINT "pages_previews_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pages_previews" ADD CONSTRAINT "pages_previews_build_id_fkey" FOREIGN KEY ("build_id") REFERENCES "pages_builds"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pages_auth_codes" ADD CONSTRAINT "pages_auth_codes_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "pages_sites"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pages_auth_codes" ADD CONSTRAINT "pages_auth_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pages_auth_codes" ADD CONSTRAINT "pages_auth_codes_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pages_sessions" ADD CONSTRAINT "pages_sessions_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "pages_sites"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pages_sessions" ADD CONSTRAINT "pages_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pages_sessions" ADD CONSTRAINT "pages_sessions_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Hand-written part (DATABASE_DESIGN §5): CHECK constraints are not part of
-- the Prisma schema.
ALTER TABLE "ci_jobs"
  ADD CONSTRAINT "ci_jobs_pages_path_length" CHECK (length("pages_path") <= 256);

ALTER TABLE "pages_sites"
  ADD CONSTRAINT "pages_sites_label_format" CHECK ("label" ~ '^[a-z0-9]([a-z0-9]|-(?=[a-z0-9])){0,39}$' AND "label" !~ '--'),
  ADD CONSTRAINT "pages_sites_branch_length" CHECK (length("branch") BETWEEN 1 AND 255),
  ADD CONSTRAINT "pages_sites_folder_length" CHECK (length("folder") <= 256 AND "folder" !~ '(^|/)\.\.?(/|$)' AND left("folder", 1) <> '/'),
  ADD CONSTRAINT "pages_sites_suspended" CHECK (("suspended_at" IS NULL) = ("suspended_reason" IS NULL)),
  ADD CONSTRAINT "pages_sites_suspended_reason_length" CHECK (length("suspended_reason") <= 500);

ALTER TABLE "pages_builds"
  ADD CONSTRAINT "pages_builds_sha_format" CHECK ("sha" ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
  ADD CONSTRAINT "pages_builds_folder_length" CHECK (length("folder") <= 256),
  ADD CONSTRAINT "pages_builds_error_length" CHECK (length("error") <= 500),
  ADD CONSTRAINT "pages_builds_size" CHECK (("bytes" IS NULL OR "bytes" >= 0) AND ("files" IS NULL OR "files" >= 0)),
  ADD CONSTRAINT "pages_builds_ready" CHECK ("state" <> 'READY' OR ("bytes" IS NOT NULL AND "files" IS NOT NULL)),
  ADD CONSTRAINT "pages_builds_finished" CHECK (("state" IN ('QUEUED', 'RUNNING')) = ("finished_at" IS NULL));

ALTER TABLE "pages_previews"
  ADD CONSTRAINT "pages_previews_number_positive" CHECK ("number" >= 1),
  ADD CONSTRAINT "pages_previews_head_sha_format" CHECK ("head_sha" ~ '^([0-9a-f]{40}|[0-9a-f]{64})$');

ALTER TABLE "pages_auth_codes"
  ADD CONSTRAINT "pages_auth_codes_hash_length" CHECK (octet_length("code_hash") = 32),
  ADD CONSTRAINT "pages_auth_codes_preview_positive" CHECK ("preview" IS NULL OR "preview" >= 1),
  ADD CONSTRAINT "pages_auth_codes_path" CHECK (left("path", 1) = '/' AND length("path") <= 2048);

ALTER TABLE "pages_sessions"
  ADD CONSTRAINT "pages_sessions_hash_length" CHECK (octet_length("token_hash") = 32),
  ADD CONSTRAINT "pages_sessions_preview_positive" CHECK ("preview" IS NULL OR "preview" >= 1);
