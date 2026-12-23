-- CreateEnum
CREATE TYPE "ReviewState" AS ENUM ('APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "DiffSide" AS ENUM ('OLD', 'NEW');

-- CreateTable
CREATE TABLE "protected_branches" (
    "id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "pattern" TEXT NOT NULL,
    "require_pull_request" BOOLEAN NOT NULL DEFAULT true,
    "required_approvals" INTEGER NOT NULL DEFAULT 1,
    "dismiss_stale_approvals" BOOLEAN NOT NULL DEFAULT true,
    "block_on_changes_requested" BOOLEAN NOT NULL DEFAULT true,
    "allow_force_push" BOOLEAN NOT NULL DEFAULT false,
    "allow_deletion" BOOLEAN NOT NULL DEFAULT false,
    "push_min_role" TEXT NOT NULL DEFAULT 'MAINTAINER',
    "merge_min_role" TEXT NOT NULL DEFAULT 'DEVELOPER',
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "protected_branches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reviews" (
    "id" UUID NOT NULL,
    "pull_request_id" UUID NOT NULL,
    "reviewer_id" UUID NOT NULL,
    "state" "ReviewState" NOT NULL,
    "commit_sha" TEXT NOT NULL,
    "body" TEXT NOT NULL DEFAULT '',
    "dismissed_by_id" UUID,
    "dismiss_reason" TEXT,
    "dismissed_at" TIMESTAMPTZ(6),
    "submitted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_comments" (
    "id" UUID NOT NULL,
    "review_id" UUID NOT NULL,
    "pull_request_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "in_reply_to_id" UUID,
    "path" TEXT NOT NULL,
    "side" "DiffSide" NOT NULL,
    "line" INTEGER NOT NULL,
    "commit_sha" TEXT NOT NULL,
    "base_sha" TEXT NOT NULL,
    "diff_hunk" TEXT NOT NULL DEFAULT '',
    "body" TEXT NOT NULL,
    "resolved_at" TIMESTAMPTZ(6),
    "resolved_by_id" UUID,
    "edited_at" TIMESTAMPTZ(6),
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "review_comments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "protected_branches_created_by_id_idx" ON "protected_branches"("created_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "protected_branches_repository_id_pattern_key" ON "protected_branches"("repository_id", "pattern");

-- CreateIndex
CREATE INDEX "reviews_pull_request_id_reviewer_id_submitted_at_idx" ON "reviews"("pull_request_id", "reviewer_id", "submitted_at");

-- CreateIndex
CREATE INDEX "reviews_reviewer_id_idx" ON "reviews"("reviewer_id");

-- CreateIndex
CREATE INDEX "reviews_dismissed_by_id_idx" ON "reviews"("dismissed_by_id");

-- CreateIndex
CREATE INDEX "review_comments_pull_request_id_created_at_idx" ON "review_comments"("pull_request_id", "created_at");

-- CreateIndex
CREATE INDEX "review_comments_review_id_idx" ON "review_comments"("review_id");

-- CreateIndex
CREATE INDEX "review_comments_author_id_idx" ON "review_comments"("author_id");

-- CreateIndex
CREATE INDEX "review_comments_in_reply_to_id_idx" ON "review_comments"("in_reply_to_id");

-- CreateIndex
CREATE INDEX "review_comments_resolved_by_id_idx" ON "review_comments"("resolved_by_id");

-- AddForeignKey
ALTER TABLE "protected_branches" ADD CONSTRAINT "protected_branches_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "protected_branches" ADD CONSTRAINT "protected_branches_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_reviewer_id_fkey" FOREIGN KEY ("reviewer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_dismissed_by_id_fkey" FOREIGN KEY ("dismissed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_review_id_fkey" FOREIGN KEY ("review_id") REFERENCES "reviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_resolved_by_id_fkey" FOREIGN KEY ("resolved_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_in_reply_to_id_fkey" FOREIGN KEY ("in_reply_to_id") REFERENCES "review_comments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand-written part (DATABASE_DESIGN §5, §6.1 step 4): CHECK constraints are
-- not part of Prisma's drift model. Limits and lists from ADR-043.
-- ---------------------------------------------------------------------------

ALTER TABLE "protected_branches"
  ADD CONSTRAINT "protected_branches_pattern_length" CHECK (length("pattern") BETWEEN 1 AND 255),
  ADD CONSTRAINT "protected_branches_required_approvals" CHECK ("required_approvals" BETWEEN 0 AND 10),
  ADD CONSTRAINT "protected_branches_push_min_role" CHECK ("push_min_role" IN ('DEVELOPER', 'MAINTAINER', 'OWNER')),
  ADD CONSTRAINT "protected_branches_merge_min_role" CHECK ("merge_min_role" IN ('DEVELOPER', 'MAINTAINER', 'OWNER'));

ALTER TABLE "reviews"
  ADD CONSTRAINT "reviews_sha_format" CHECK ("commit_sha" ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
  ADD CONSTRAINT "reviews_body_length" CHECK (length("body") <= 65536),
  -- Dismissed: when is known; the reason too (a person gives one, the system
  -- writes 'stale'). Not dismissed: no dismissal data.
  ADD CONSTRAINT "reviews_dismissal"
    CHECK (("state" = 'DISMISSED' AND "dismissed_at" IS NOT NULL AND "dismiss_reason" IS NOT NULL
            AND length("dismiss_reason") BETWEEN 1 AND 1000)
        OR ("state" <> 'DISMISSED' AND "dismissed_at" IS NULL AND "dismissed_by_id" IS NULL AND "dismiss_reason" IS NULL));

ALTER TABLE "review_comments"
  ADD CONSTRAINT "review_comments_line" CHECK ("line" >= 1),
  ADD CONSTRAINT "review_comments_path_length" CHECK (length("path") BETWEEN 1 AND 4096),
  ADD CONSTRAINT "review_comments_sha_format"
    CHECK ("commit_sha" ~ '^([0-9a-f]{40}|[0-9a-f]{64})$' AND "base_sha" ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
  ADD CONSTRAINT "review_comments_diff_hunk_length" CHECK (length("diff_hunk") <= 4096),
  ADD CONSTRAINT "review_comments_body"
    CHECK (("deleted_at" IS NULL AND length("body") BETWEEN 1 AND 65536)
        OR ("deleted_at" IS NOT NULL AND "body" = '')),
  ADD CONSTRAINT "review_comments_not_self_reply" CHECK ("in_reply_to_id" IS NULL OR "in_reply_to_id" <> "id"),
  -- Only a thread's root is resolved; resolved_at and resolved_by_id go together.
  ADD CONSTRAINT "review_comments_resolution"
    CHECK (("resolved_at" IS NULL AND "resolved_by_id" IS NULL)
        OR ("resolved_at" IS NOT NULL AND "resolved_by_id" IS NOT NULL AND "in_reply_to_id" IS NULL));

ALTER TABLE "pull_request_events" DROP CONSTRAINT "pull_request_events_type";
ALTER TABLE "pull_request_events"
  ADD CONSTRAINT "pull_request_events_type"
    CHECK ("type" IN ('opened', 'pushed', 'title_changed', 'ready_for_review', 'converted_to_draft',
                      'review_requested', 'review_request_removed', 'closed', 'reopened', 'merged',
                      'branch_deleted', 'branch_restored', 'review_dismissed'));

ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type";
ALTER TABLE "notifications"
  ADD CONSTRAINT "notifications_type"
    CHECK ("type" IN ('pull_request.review_requested', 'pull_request.commented',
                      'pull_request.merged', 'pull_request.closed',
                      'pull_request.approved', 'pull_request.changes_requested', 'pull_request.reviewed'));
