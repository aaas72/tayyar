-- Phase 19 (ADR-070): mentions. Who was told about which text, the e-mail
-- setting for mentions, and the two notification types.
-- AlterTable
ALTER TABLE "users" ADD COLUMN     "email_mentions" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "mentions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "issue_id" UUID,
    "pull_request_id" UUID,
    "issue_comment_id" UUID,
    "pr_comment_id" UUID,
    "review_id" UUID,
    "review_comment_id" UUID,
    "source_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mentions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mentions_user_id_idx" ON "mentions"("user_id");

-- CreateIndex
CREATE INDEX "mentions_repository_id_idx" ON "mentions"("repository_id");

-- CreateIndex
CREATE INDEX "mentions_issue_id_idx" ON "mentions"("issue_id");

-- CreateIndex
CREATE INDEX "mentions_pull_request_id_idx" ON "mentions"("pull_request_id");

-- CreateIndex
CREATE INDEX "mentions_issue_comment_id_idx" ON "mentions"("issue_comment_id");

-- CreateIndex
CREATE INDEX "mentions_pr_comment_id_idx" ON "mentions"("pr_comment_id");

-- CreateIndex
CREATE INDEX "mentions_review_id_idx" ON "mentions"("review_id");

-- CreateIndex
CREATE INDEX "mentions_review_comment_id_idx" ON "mentions"("review_comment_id");

-- CreateIndex
CREATE UNIQUE INDEX "mentions_source_id_user_id_key" ON "mentions"("source_id", "user_id");

-- AddForeignKey
ALTER TABLE "mentions" ADD CONSTRAINT "mentions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mentions" ADD CONSTRAINT "mentions_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mentions" ADD CONSTRAINT "mentions_issue_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "issues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mentions" ADD CONSTRAINT "mentions_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mentions" ADD CONSTRAINT "mentions_issue_comment_id_fkey" FOREIGN KEY ("issue_comment_id") REFERENCES "issue_comments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mentions" ADD CONSTRAINT "mentions_pr_comment_id_fkey" FOREIGN KEY ("pr_comment_id") REFERENCES "pr_comments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mentions" ADD CONSTRAINT "mentions_review_id_fkey" FOREIGN KEY ("review_id") REFERENCES "reviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mentions" ADD CONSTRAINT "mentions_review_comment_id_fkey" FOREIGN KEY ("review_comment_id") REFERENCES "review_comments"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- One thread, at most one comment or review, and source_id naming the text (ADR-070 §3).
ALTER TABLE "mentions"
  ADD CONSTRAINT "mentions_one_thread"
    CHECK (num_nonnulls("issue_id", "pull_request_id") = 1),
  ADD CONSTRAINT "mentions_one_source"
    CHECK (num_nonnulls("issue_comment_id", "pr_comment_id", "review_id", "review_comment_id") <= 1),
  ADD CONSTRAINT "mentions_issue_sources"
    CHECK ("issue_id" IS NULL OR num_nonnulls("pr_comment_id", "review_id", "review_comment_id") = 0),
  ADD CONSTRAINT "mentions_pull_request_sources"
    CHECK ("pull_request_id" IS NULL OR "issue_comment_id" IS NULL),
  ADD CONSTRAINT "mentions_source_id"
    CHECK ("source_id" = COALESCE("issue_comment_id", "pr_comment_id", "review_id", "review_comment_id", "issue_id", "pull_request_id"));

ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type";
ALTER TABLE "notifications"
  ADD CONSTRAINT "notifications_type"
    CHECK ("type" IN ('pull_request.review_requested', 'pull_request.commented',
                      'pull_request.merged', 'pull_request.closed',
                      'pull_request.approved', 'pull_request.changes_requested', 'pull_request.reviewed',
                      'pull_request.mentioned',
                      'issue.assigned', 'issue.commented', 'issue.closed', 'issue.reopened',
                      'issue.mentioned',
                      'ci.run_failed'));
