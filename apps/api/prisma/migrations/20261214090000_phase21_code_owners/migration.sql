-- Phase 21 (ADR-073): CODEOWNERS. A protection rule may require code owner
-- approval; reviewers asked as code owners are marked; a timeline event for
-- the automatic request.

-- AlterTable
ALTER TABLE "protected_branches" ADD COLUMN     "require_code_owner_review" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "pull_request_reviewers" ADD COLUMN     "is_code_owner" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "pull_request_events" DROP CONSTRAINT "pull_request_events_type";
ALTER TABLE "pull_request_events"
  ADD CONSTRAINT "pull_request_events_type"
    CHECK ("type" IN ('opened', 'pushed', 'title_changed', 'ready_for_review', 'converted_to_draft',
                      'review_requested', 'review_request_removed', 'closed', 'reopened', 'merged',
                      'branch_deleted', 'branch_restored', 'review_dismissed', 'suggestions_applied',
                      'code_owners_requested'));
