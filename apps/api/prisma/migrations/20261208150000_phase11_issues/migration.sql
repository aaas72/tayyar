-- Phase 11: issues (ADR-058, DATABASE_DESIGN §2.5).

-- CreateEnum
CREATE TYPE "IssueState" AS ENUM ('OPEN', 'CLOSED');

-- CreateEnum
CREATE TYPE "IssueCloseReason" AS ENUM ('COMPLETED', 'NOT_PLANNED');

-- AlterTable
ALTER TABLE "notifications" ADD COLUMN     "issue_id" UUID;

-- Pull requests and issues share the number counter (ADR-058 §2). Renamed,
-- not re-created: existing repositories keep their next number.
ALTER TABLE "repositories" RENAME COLUMN "next_pr_number" TO "next_number";
ALTER TABLE "repositories" RENAME CONSTRAINT "repositories_next_pr_number_positive" TO "repositories_next_number_positive";

-- CreateTable
CREATE TABLE "issues" (
    "id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL DEFAULT '',
    "author_id" UUID NOT NULL,
    "state" "IssueState" NOT NULL DEFAULT 'OPEN',
    "close_reason" "IssueCloseReason",
    "closed_by_id" UUID,
    "closed_at" TIMESTAMPTZ(6),
    "comment_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "issues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "issue_comments" (
    "id" UUID NOT NULL,
    "issue_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "edited_at" TIMESTAMPTZ(6),
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "issue_comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "issue_events" (
    "id" UUID NOT NULL,
    "issue_id" UUID NOT NULL,
    "actor_id" UUID,
    "type" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "issue_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "labels" (
    "id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "labels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "issue_labels" (
    "issue_id" UUID NOT NULL,
    "label_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "issue_labels_pkey" PRIMARY KEY ("issue_id","label_id")
);

-- CreateTable
CREATE TABLE "issue_assignees" (
    "issue_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "assigned_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "issue_assignees_pkey" PRIMARY KEY ("issue_id","user_id")
);

-- CreateTable
CREATE TABLE "pull_request_issue_links" (
    "pull_request_id" UUID NOT NULL,
    "issue_id" UUID NOT NULL,

    CONSTRAINT "pull_request_issue_links_pkey" PRIMARY KEY ("pull_request_id","issue_id")
);

-- CreateIndex
CREATE INDEX "issues_repository_id_state_number_idx" ON "issues"("repository_id", "state", "number" DESC);

-- CreateIndex
CREATE INDEX "issues_repository_id_updated_at_idx" ON "issues"("repository_id", "updated_at" DESC);

-- CreateIndex
CREATE INDEX "issues_author_id_idx" ON "issues"("author_id");

-- CreateIndex
CREATE INDEX "issues_closed_by_id_idx" ON "issues"("closed_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "issues_repository_id_number_key" ON "issues"("repository_id", "number");

-- CreateIndex
CREATE INDEX "issue_comments_issue_id_created_at_idx" ON "issue_comments"("issue_id", "created_at");

-- CreateIndex
CREATE INDEX "issue_comments_author_id_idx" ON "issue_comments"("author_id");

-- CreateIndex
CREATE INDEX "issue_events_issue_id_created_at_idx" ON "issue_events"("issue_id", "created_at");

-- CreateIndex
CREATE INDEX "issue_events_actor_id_idx" ON "issue_events"("actor_id");

-- CreateIndex
CREATE INDEX "labels_repository_id_idx" ON "labels"("repository_id");

-- CreateIndex
CREATE INDEX "issue_labels_label_id_idx" ON "issue_labels"("label_id");

-- CreateIndex
CREATE INDEX "issue_assignees_user_id_idx" ON "issue_assignees"("user_id");

-- CreateIndex
CREATE INDEX "issue_assignees_assigned_by_id_idx" ON "issue_assignees"("assigned_by_id");

-- CreateIndex
CREATE INDEX "pull_request_issue_links_issue_id_idx" ON "pull_request_issue_links"("issue_id");

-- CreateIndex
CREATE INDEX "notifications_issue_id_idx" ON "notifications"("issue_id");

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_issue_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "issues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issues" ADD CONSTRAINT "issues_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issues" ADD CONSTRAINT "issues_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issues" ADD CONSTRAINT "issues_closed_by_id_fkey" FOREIGN KEY ("closed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issue_comments" ADD CONSTRAINT "issue_comments_issue_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "issues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issue_comments" ADD CONSTRAINT "issue_comments_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issue_events" ADD CONSTRAINT "issue_events_issue_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "issues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issue_events" ADD CONSTRAINT "issue_events_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "labels" ADD CONSTRAINT "labels_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issue_labels" ADD CONSTRAINT "issue_labels_issue_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "issues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issue_labels" ADD CONSTRAINT "issue_labels_label_id_fkey" FOREIGN KEY ("label_id") REFERENCES "labels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issue_assignees" ADD CONSTRAINT "issue_assignees_issue_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "issues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issue_assignees" ADD CONSTRAINT "issue_assignees_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issue_assignees" ADD CONSTRAINT "issue_assignees_assigned_by_id_fkey" FOREIGN KEY ("assigned_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pull_request_issue_links" ADD CONSTRAINT "pull_request_issue_links_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pull_request_issue_links" ADD CONSTRAINT "pull_request_issue_links_issue_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "issues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand-written part (DATABASE_DESIGN §5): CHECK constraints and the
-- case-insensitive label name index are not part of Prisma's drift model.
-- Limits from ADR-058 §4, §11 (the same as pull requests, ADR-042 §12).
-- ---------------------------------------------------------------------------

ALTER TABLE "issues"
  ADD CONSTRAINT "issues_number_positive" CHECK ("number" >= 1),
  ADD CONSTRAINT "issues_title_length" CHECK (length("title") BETWEEN 1 AND 256),
  ADD CONSTRAINT "issues_body_length" CHECK (length("body") <= 65536),
  ADD CONSTRAINT "issues_comment_count" CHECK ("comment_count" >= 0),
  -- Closed: reason, time and who are known. Open: none of them.
  ADD CONSTRAINT "issues_closed_fields"
    CHECK (("state" = 'CLOSED' AND "close_reason" IS NOT NULL AND "closed_at" IS NOT NULL AND "closed_by_id" IS NOT NULL)
        OR ("state" = 'OPEN' AND "close_reason" IS NULL AND "closed_at" IS NULL AND "closed_by_id" IS NULL));

ALTER TABLE "issue_comments"
  ADD CONSTRAINT "issue_comments_body"
    CHECK (("deleted_at" IS NULL AND length("body") BETWEEN 1 AND 65536)
        OR ("deleted_at" IS NOT NULL AND "body" = ''));

ALTER TABLE "issue_events"
  ADD CONSTRAINT "issue_events_type"
    CHECK ("type" IN ('closed', 'reopened', 'title_changed', 'labeled', 'unlabeled',
                      'assigned', 'unassigned', 'referenced', 'closed_by_pull_request')),
  ADD CONSTRAINT "issue_events_metadata_object" CHECK (jsonb_typeof("metadata") = 'object');

ALTER TABLE "labels"
  ADD CONSTRAINT "labels_name_length" CHECK (length("name") BETWEEN 1 AND 50 AND "name" = btrim("name")),
  ADD CONSTRAINT "labels_color_format" CHECK ("color" ~ '^#[0-9a-f]{6}$'),
  ADD CONSTRAINT "labels_description_length" CHECK (length("description") <= 100);
CREATE UNIQUE INDEX "labels_repository_id_lower_name_key" ON "labels" ("repository_id", lower("name"));

ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type";
ALTER TABLE "notifications"
  ADD CONSTRAINT "notifications_type"
    CHECK ("type" IN ('pull_request.review_requested', 'pull_request.commented',
                      'pull_request.merged', 'pull_request.closed',
                      'pull_request.approved', 'pull_request.changes_requested', 'pull_request.reviewed',
                      'issue.assigned', 'issue.commented', 'issue.closed', 'issue.reopened')),
  ADD CONSTRAINT "notifications_issue_has_repository"
    CHECK ("issue_id" IS NULL OR "repository_id" IS NOT NULL),
  ADD CONSTRAINT "notifications_one_subject"
    CHECK ("issue_id" IS NULL OR "pull_request_id" IS NULL);

-- The timeline is append-only for the application (ADR-058 §7). Repository
-- purge still removes it: referential actions run as the table owner.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tayyar_app') THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "issue_events" FROM tayyar_app;
  END IF;
END
$$;

