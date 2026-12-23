-- CreateEnum
CREATE TYPE "PullRequestState" AS ENUM ('OPEN', 'CLOSED', 'MERGED');

-- CreateEnum
CREATE TYPE "MergeMethod" AS ENUM ('MERGE', 'SQUASH');

-- CreateTable
CREATE TABLE "pull_requests" (
    "id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL DEFAULT '',
    "author_id" UUID NOT NULL,
    "source_branch" TEXT NOT NULL,
    "target_branch" TEXT NOT NULL,
    "open_source_branch" TEXT,
    "head_sha" TEXT NOT NULL,
    "base_sha" TEXT NOT NULL,
    "state" "PullRequestState" NOT NULL DEFAULT 'OPEN',
    "is_draft" BOOLEAN NOT NULL DEFAULT false,
    "merge_method" "MergeMethod",
    "merge_commit_sha" TEXT,
    "merged_by_id" UUID,
    "merged_at" TIMESTAMPTZ(6),
    "closed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "pull_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pull_request_reviewers" (
    "pull_request_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "is_required" BOOLEAN NOT NULL DEFAULT false,
    "requested_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pull_request_reviewers_pkey" PRIMARY KEY ("pull_request_id","user_id")
);

-- CreateTable
CREATE TABLE "pr_comments" (
    "id" UUID NOT NULL,
    "pull_request_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "edited_at" TIMESTAMPTZ(6),
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pr_comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pull_request_events" (
    "id" UUID NOT NULL,
    "pull_request_id" UUID NOT NULL,
    "actor_id" UUID,
    "type" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pull_request_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "repository_id" UUID,
    "pull_request_id" UUID,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "read_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "pull_requests_repository_id_state_updated_at_idx" ON "pull_requests"("repository_id", "state", "updated_at" DESC);

-- CreateIndex
CREATE INDEX "pull_requests_author_id_idx" ON "pull_requests"("author_id");

-- CreateIndex
CREATE INDEX "pull_requests_merged_by_id_idx" ON "pull_requests"("merged_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "pull_requests_repository_id_number_key" ON "pull_requests"("repository_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "pull_requests_repository_id_open_source_branch_target_branc_key" ON "pull_requests"("repository_id", "open_source_branch", "target_branch");

-- CreateIndex
CREATE INDEX "pull_request_reviewers_user_id_idx" ON "pull_request_reviewers"("user_id");

-- CreateIndex
CREATE INDEX "pull_request_reviewers_requested_by_id_idx" ON "pull_request_reviewers"("requested_by_id");

-- CreateIndex
CREATE INDEX "pr_comments_pull_request_id_created_at_idx" ON "pr_comments"("pull_request_id", "created_at");

-- CreateIndex
CREATE INDEX "pr_comments_author_id_idx" ON "pr_comments"("author_id");

-- CreateIndex
CREATE INDEX "pull_request_events_pull_request_id_created_at_idx" ON "pull_request_events"("pull_request_id", "created_at");

-- CreateIndex
CREATE INDEX "pull_request_events_actor_id_idx" ON "pull_request_events"("actor_id");

-- CreateIndex
CREATE INDEX "notifications_user_id_read_at_created_at_idx" ON "notifications"("user_id", "read_at", "created_at" DESC);

-- CreateIndex
CREATE INDEX "notifications_read_at_idx" ON "notifications"("read_at");

-- CreateIndex
CREATE INDEX "notifications_repository_id_idx" ON "notifications"("repository_id");

-- CreateIndex
CREATE INDEX "notifications_pull_request_id_idx" ON "notifications"("pull_request_id");

-- AddForeignKey
ALTER TABLE "pull_requests" ADD CONSTRAINT "pull_requests_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pull_requests" ADD CONSTRAINT "pull_requests_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pull_requests" ADD CONSTRAINT "pull_requests_merged_by_id_fkey" FOREIGN KEY ("merged_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pull_request_reviewers" ADD CONSTRAINT "pull_request_reviewers_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pull_request_reviewers" ADD CONSTRAINT "pull_request_reviewers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pull_request_reviewers" ADD CONSTRAINT "pull_request_reviewers_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pr_comments" ADD CONSTRAINT "pr_comments_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pr_comments" ADD CONSTRAINT "pr_comments_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pull_request_events" ADD CONSTRAINT "pull_request_events_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pull_request_events" ADD CONSTRAINT "pull_request_events_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand-written part (DATABASE_DESIGN §5, §6.1 step 4): CHECK constraints are
-- not part of Prisma's drift model. Limits and lists from ADR-042.
-- ---------------------------------------------------------------------------

ALTER TABLE "pull_requests"
  ADD CONSTRAINT "pull_requests_number_positive" CHECK ("number" >= 1),
  ADD CONSTRAINT "pull_requests_title_length" CHECK (length("title") BETWEEN 1 AND 256),
  ADD CONSTRAINT "pull_requests_body_length" CHECK (length("body") <= 65536),
  ADD CONSTRAINT "pull_requests_branches_differ" CHECK ("source_branch" <> "target_branch"),
  ADD CONSTRAINT "pull_requests_branch_length" CHECK (length("source_branch") BETWEEN 1 AND 255 AND length("target_branch") BETWEEN 1 AND 255),
  ADD CONSTRAINT "pull_requests_sha_format"
    CHECK ("head_sha" ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'
       AND "base_sha" ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'
       AND ("merge_commit_sha" IS NULL OR "merge_commit_sha" ~ '^([0-9a-f]{40}|[0-9a-f]{64})$')),
  -- open_source_branch mirrors source_branch exactly while the PR is open, so
  -- the unique (repository_id, open_source_branch, target_branch) allows one
  -- open PR per pair and any number of closed ones (NULLs never collide).
  ADD CONSTRAINT "pull_requests_open_source_branch"
    CHECK (("state" = 'OPEN' AND "open_source_branch" IS NOT DISTINCT FROM "source_branch")
        OR ("state" <> 'OPEN' AND "open_source_branch" IS NULL)),
  ADD CONSTRAINT "pull_requests_closed_at"
    CHECK (("state" = 'OPEN') = ("closed_at" IS NULL)),
  -- Merged: who and when are known; the method is NULL for a merge detected
  -- from a direct push (ADR-042 §4). Not merged: no merge data at all.
  ADD CONSTRAINT "pull_requests_merge_fields"
    CHECK (("state" = 'MERGED' AND "merged_at" IS NOT NULL AND "merged_by_id" IS NOT NULL)
        OR ("state" <> 'MERGED' AND "merged_at" IS NULL AND "merged_by_id" IS NULL
            AND "merge_method" IS NULL AND "merge_commit_sha" IS NULL));

ALTER TABLE "pr_comments"
  ADD CONSTRAINT "pr_comments_body"
    CHECK (("deleted_at" IS NULL AND length("body") BETWEEN 1 AND 65536)
        OR ("deleted_at" IS NOT NULL AND "body" = ''));

ALTER TABLE "pull_request_events"
  ADD CONSTRAINT "pull_request_events_type"
    CHECK ("type" IN ('opened', 'pushed', 'title_changed', 'ready_for_review', 'converted_to_draft',
                      'review_requested', 'review_request_removed', 'closed', 'reopened', 'merged',
                      'branch_deleted', 'branch_restored')),
  ADD CONSTRAINT "pull_request_events_metadata_object" CHECK (jsonb_typeof("metadata") = 'object');

ALTER TABLE "notifications"
  ADD CONSTRAINT "notifications_type"
    CHECK ("type" IN ('pull_request.review_requested', 'pull_request.commented',
                      'pull_request.merged', 'pull_request.closed')),
  ADD CONSTRAINT "notifications_payload_object" CHECK (jsonb_typeof("payload") = 'object'),
  ADD CONSTRAINT "notifications_pull_request_has_repository"
    CHECK ("pull_request_id" IS NULL OR "repository_id" IS NOT NULL);
