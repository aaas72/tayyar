-- Phase 17: code search (ADR-068, DATABASE_DESIGN §2.8).
-- pg_trgm ships with PostgreSQL and is a trusted extension: tayyar_migrator
-- (CREATE on the database) installs it; the GIN indexes below need it.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- CreateEnum
CREATE TYPE "CodeSearchState" AS ENUM ('QUEUED', 'RUNNING', 'READY', 'FAILED');

-- CreateTable
CREATE TABLE "code_search_repos" (
    "repository_id" UUID NOT NULL,
    "commit_sha" TEXT,
    "branch" TEXT,
    "state" "CodeSearchState" NOT NULL DEFAULT 'QUEUED',
    "queued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leased_until" TIMESTAMPTZ(6),
    "indexed_at" TIMESTAMPTZ(6),
    "files" INTEGER NOT NULL DEFAULT 0,
    "bytes" BIGINT NOT NULL DEFAULT 0,
    "partial" BOOLEAN NOT NULL DEFAULT false,
    "error" TEXT,

    CONSTRAINT "code_search_repos_pkey" PRIMARY KEY ("repository_id")
);

-- CreateTable
CREATE TABLE "code_search_files" (
    "repository_id" UUID NOT NULL,
    "path" TEXT NOT NULL,
    "blob_oid" TEXT NOT NULL,
    "ext" TEXT NOT NULL,
    "language" TEXT,
    "size" INTEGER NOT NULL,
    "content" TEXT NOT NULL,

    CONSTRAINT "code_search_files_pkey" PRIMARY KEY ("repository_id","path")
);

-- CreateIndex
CREATE INDEX "code_search_repos_state_queued_at_idx" ON "code_search_repos"("state", "queued_at");

-- CreateIndex
CREATE INDEX "code_search_files_content_trgm" ON "code_search_files" USING GIN ("content" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "code_search_files_path_trgm" ON "code_search_files" USING GIN ("path" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "code_search_files_repository_id_language_idx" ON "code_search_files"("repository_id", "language");

-- AddForeignKey
ALTER TABLE "code_search_repos" ADD CONSTRAINT "code_search_repos_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "code_search_files" ADD CONSTRAINT "code_search_files_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Hand-written part (DATABASE_DESIGN §5): CHECK constraints are not part of
-- the Prisma schema; `pnpm db:drift` stays empty.
ALTER TABLE "code_search_repos"
  ADD CONSTRAINT "code_search_repos_commit_sha_format" CHECK ("commit_sha" IS NULL OR "commit_sha" ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
  ADD CONSTRAINT "code_search_repos_error_length" CHECK (length("error") <= 500),
  ADD CONSTRAINT "code_search_repos_counts" CHECK ("files" >= 0 AND "bytes" >= 0);

ALTER TABLE "code_search_files"
  ADD CONSTRAINT "code_search_files_blob_oid_format" CHECK ("blob_oid" ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
  ADD CONSTRAINT "code_search_files_path_length" CHECK (length("path") BETWEEN 1 AND 4096),
  ADD CONSTRAINT "code_search_files_ext_format" CHECK ("ext" ~ '^[a-z0-9_+-]{0,20}$' OR length("ext") <= 64),
  ADD CONSTRAINT "code_search_files_size" CHECK ("size" >= 0);
