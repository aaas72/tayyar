-- Phase 13 (ADR-064 §4): secret scanning on push, on by default, per repository.
ALTER TABLE "repositories" ADD COLUMN "secret_scan_enabled" BOOLEAN NOT NULL DEFAULT true;
