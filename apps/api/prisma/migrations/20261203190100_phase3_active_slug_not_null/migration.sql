-- repositories_active_slug from phase3_authorization let an active row with
-- active_slug = NULL through: `active_slug = slug` is NULL there, and a CHECK
-- only rejects FALSE. IS NOT DISTINCT FROM never yields NULL.
ALTER TABLE "repositories" DROP CONSTRAINT "repositories_active_slug";
ALTER TABLE "repositories"
  ADD CONSTRAINT "repositories_active_slug" CHECK (
    ("deleted_at" IS NULL AND "active_slug" IS NOT DISTINCT FROM "slug")
    OR ("deleted_at" IS NOT NULL AND "active_slug" IS NULL)
  );
