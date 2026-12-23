-- Phase 12 (ADR-060 §14): the commit subject is kept on the run, so the run
-- list needs no Git call per row and survives a force push.
ALTER TABLE "ci_runs" ADD COLUMN "title" TEXT NOT NULL DEFAULT '';
ALTER TABLE "ci_runs" ADD CONSTRAINT "ci_runs_title_length" CHECK (char_length("title") <= 200);
