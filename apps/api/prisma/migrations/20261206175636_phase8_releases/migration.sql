-- CreateTable
CREATE TABLE "releases" (
    "id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "tag_name" TEXT NOT NULL,
    "target_sha" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "is_prerelease" BOOLEAN NOT NULL DEFAULT false,
    "is_draft" BOOLEAN NOT NULL DEFAULT true,
    "author_id" UUID NOT NULL,
    "published_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "releases_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "releases_repository_id_published_at_idx" ON "releases"("repository_id", "published_at");

-- CreateIndex
CREATE INDEX "releases_author_id_idx" ON "releases"("author_id");

-- CreateIndex
CREATE UNIQUE INDEX "releases_repository_id_tag_name_key" ON "releases"("repository_id", "tag_name");

-- AddForeignKey
ALTER TABLE "releases" ADD CONSTRAINT "releases_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "releases" ADD CONSTRAINT "releases_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand-written part (DATABASE_DESIGN §5, §6.1 step 4): CHECK constraints are
-- not part of Prisma's drift model. Rules and limits from ADR-044.
-- The tag pattern is @tayyar/shared SEMVER_TAG_SOURCE ("v" + SemVer 2.0.0).
-- ---------------------------------------------------------------------------

ALTER TABLE "releases"
  ADD CONSTRAINT "releases_tag_name_semver" CHECK (
    length("tag_name") <= 255
    AND "tag_name" ~ '^v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$'
  ),
  ADD CONSTRAINT "releases_target_sha_format" CHECK ("target_sha" ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
  ADD CONSTRAINT "releases_title_length" CHECK (length("title") BETWEEN 1 AND 256),
  ADD CONSTRAINT "releases_notes_length" CHECK (length("notes") <= 65536),
  ADD CONSTRAINT "releases_published" CHECK (("is_draft" AND "published_at" IS NULL) OR (NOT "is_draft" AND "published_at" IS NOT NULL));
