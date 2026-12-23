-- Phase 20 (ADR-072): code suggestions in line comments.
-- review_comments: a line range (start_line) and the applied state of the
-- suggestion in body; a pull request timeline event for applied suggestions.

-- AlterTable
ALTER TABLE "review_comments" ADD COLUMN     "start_line" INTEGER,
ADD COLUMN     "suggestion_applied_at" TIMESTAMPTZ(6),
ADD COLUMN     "suggestion_applied_by_id" UUID,
ADD COLUMN     "suggestion_applied_commit_sha" TEXT;

-- CreateIndex
CREATE INDEX "review_comments_suggestion_applied_by_id_idx" ON "review_comments"("suggestion_applied_by_id");

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_suggestion_applied_by_id_fkey" FOREIGN KEY ("suggestion_applied_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Range: first line before the commented line, at most 50 lines; on root comments only.
ALTER TABLE "review_comments"
  ADD CONSTRAINT "review_comments_start_line"
    CHECK ("start_line" IS NULL OR ("start_line" >= 1 AND "start_line" < "line" AND "line" - "start_line" < 50 AND "in_reply_to_id" IS NULL)),
  ADD CONSTRAINT "review_comments_suggestion_applied"
    CHECK (("suggestion_applied_commit_sha" IS NULL) = ("suggestion_applied_by_id" IS NULL)
       AND ("suggestion_applied_commit_sha" IS NULL) = ("suggestion_applied_at" IS NULL));

ALTER TABLE "pull_request_events" DROP CONSTRAINT "pull_request_events_type";
ALTER TABLE "pull_request_events"
  ADD CONSTRAINT "pull_request_events_type"
    CHECK ("type" IN ('opened', 'pushed', 'title_changed', 'ready_for_review', 'converted_to_draft',
                      'review_requested', 'review_request_removed', 'closed', 'reopened', 'merged',
                      'branch_deleted', 'branch_restored', 'review_dismissed', 'suggestions_applied'));
