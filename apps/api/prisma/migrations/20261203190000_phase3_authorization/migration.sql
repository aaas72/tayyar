-- CreateEnum
CREATE TYPE "ProjectRole" AS ENUM ('OWNER', 'MAINTAINER', 'DEVELOPER', 'REPORTER');

-- CreateEnum
CREATE TYPE "CollaboratorRole" AS ENUM ('MAINTAINER', 'DEVELOPER', 'REPORTER');

-- AlterTable
ALTER TABLE "namespaces" ADD COLUMN     "project_id" UUID;

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "created_by_id" UUID NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_members" (
    "project_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "ProjectRole" NOT NULL,
    "granted_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "project_members_pkey" PRIMARY KEY ("project_id","user_id")
);

-- CreateTable
CREATE TABLE "repositories" (
    "id" UUID NOT NULL,
    "namespace_id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "active_slug" TEXT,
    "description" TEXT NOT NULL DEFAULT '',
    "created_by_id" UUID NOT NULL,
    "default_branch" TEXT NOT NULL DEFAULT 'main',
    "next_pr_number" INTEGER NOT NULL DEFAULT 1,
    "size_bytes" BIGINT NOT NULL DEFAULT 0,
    "is_archived" BOOLEAN NOT NULL DEFAULT false,
    "is_empty" BOOLEAN NOT NULL DEFAULT true,
    "pushed_at" TIMESTAMPTZ(6),
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "repositories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "repository_members" (
    "repository_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "CollaboratorRole" NOT NULL,
    "granted_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "repository_members_pkey" PRIMARY KEY ("repository_id","user_id")
);

-- CreateTable
CREATE TABLE "admin_access_marks" (
    "credential_id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_access_marks_pkey" PRIMARY KEY ("credential_id","repository_id","day")
);

-- CreateIndex
CREATE INDEX "project_members_user_id_idx" ON "project_members"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "repositories_namespace_id_active_slug_key" ON "repositories"("namespace_id", "active_slug");

-- CreateIndex
CREATE INDEX "repository_members_user_id_idx" ON "repository_members"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "namespaces_project_id_key" ON "namespaces"("project_id");

-- AddForeignKey
ALTER TABLE "namespaces" ADD CONSTRAINT "namespaces_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_granted_by_id_fkey" FOREIGN KEY ("granted_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_namespace_id_fkey" FOREIGN KEY ("namespace_id") REFERENCES "namespaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repository_members" ADD CONSTRAINT "repository_members_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repository_members" ADD CONSTRAINT "repository_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repository_members" ADD CONSTRAINT "repository_members_granted_by_id_fkey" FOREIGN KEY ("granted_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Hand-written part: what Prisma cannot express (DATABASE_DESIGN §6b).
-- CHECK constraints are not part of Prisma's drift model, so
-- `prisma migrate diff` stays empty. tayyar_app gets row privileges on the new
-- tables through the migrator's default privileges.
-- ---------------------------------------------------------------------------

-- A namespace belongs to exactly one user or one project (§2.2). Replaces the
-- Phase 2 user-only check.
ALTER TABLE "namespaces" DROP CONSTRAINT "namespaces_user_kind";
ALTER TABLE "namespaces"
  ADD CONSTRAINT "namespaces_owner_xor" CHECK (
    ("kind" = 'USER' AND "user_id" IS NOT NULL AND "project_id" IS NULL)
    OR ("kind" = 'PROJECT' AND "project_id" IS NOT NULL AND "user_id" IS NULL)
  ),
  -- Project slugs share the URL space with usernames, so the same format
  -- (ADR-024, ADR-038) applies to every namespace path.
  ADD CONSTRAINT "namespaces_path_format"
    CHECK ("path" ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$' AND position('--' in "path") = 0);

ALTER TABLE "projects"
  ADD CONSTRAINT "projects_name_length" CHECK (length("name") BETWEEN 1 AND 100),
  ADD CONSTRAINT "projects_description_length" CHECK (length("description") <= 1000);

-- Repository slugs (GIT_ENGINE_DESIGN §5, ADR-038): never used in a path,
-- only for lookups. active_slug replaces a partial unique index (§5): it
-- equals slug while the repository is active and is NULL once soft-deleted.
ALTER TABLE "repositories"
  ADD CONSTRAINT "repositories_slug_format" CHECK (
    "slug" ~ '^[a-z0-9]([a-z0-9._-]{0,98}[a-z0-9])?$'
    AND "slug" NOT LIKE '%.git'
    AND position('..' in "slug") = 0
  ),
  ADD CONSTRAINT "repositories_active_slug" CHECK (
    ("deleted_at" IS NULL AND "active_slug" = "slug")
    OR ("deleted_at" IS NOT NULL AND "active_slug" IS NULL)
  ),
  ADD CONSTRAINT "repositories_description_length" CHECK (length("description") <= 1000),
  ADD CONSTRAINT "repositories_next_pr_number_positive" CHECK ("next_pr_number" >= 1),
  ADD CONSTRAINT "repositories_size_nonnegative" CHECK ("size_bytes" >= 0);
