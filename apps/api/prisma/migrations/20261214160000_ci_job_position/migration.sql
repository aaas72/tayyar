-- CI job order (open issue from Phase 17): every job of a run was written
-- with the same created_at (now() is the transaction start) and ids are
-- UUIDv7 with random bits inside one millisecond, so the run page and the
-- runner took the jobs in an undefined order. "position" is the job's place
-- in .tayyar/ci.yml. Existing runs keep the order they were shown in so far.

-- AlterTable
ALTER TABLE "ci_jobs" ADD COLUMN "position" INTEGER NOT NULL DEFAULT 0;

UPDATE "ci_jobs" AS j
SET "position" = o.rn
FROM (SELECT id, (row_number() OVER (PARTITION BY run_id ORDER BY created_at, id) - 1)::int AS rn FROM "ci_jobs") AS o
WHERE o.id = j.id;

ALTER TABLE "ci_jobs" ADD CONSTRAINT "ci_jobs_position_check" CHECK ("position" >= 0);

-- CreateIndex
CREATE UNIQUE INDEX "ci_jobs_run_id_position_key" ON "ci_jobs"("run_id", "position");
