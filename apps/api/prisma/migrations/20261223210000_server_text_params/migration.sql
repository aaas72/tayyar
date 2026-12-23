-- Server texts as codes (ADR-084, stage 3): the existing text columns now hold
-- a stable code (rows written before may still hold a Turkish sentence) and
-- these hold the code's values; the web words them in the viewer's language.
ALTER TABLE "ci_runs" ADD COLUMN "config_error_params" JSONB;
ALTER TABLE "ci_runs"
  ADD CONSTRAINT "ci_runs_config_error_params_object" CHECK ("config_error_params" IS NULL OR (jsonb_typeof("config_error_params") = 'object' AND octet_length("config_error_params"::text) <= 4096));

ALTER TABLE "pages_builds" ADD COLUMN "error_params" JSONB;
ALTER TABLE "pages_builds"
  ADD CONSTRAINT "pages_builds_error_params_object" CHECK ("error_params" IS NULL OR (jsonb_typeof("error_params") = 'object' AND octet_length("error_params"::text) <= 4096));

ALTER TABLE "advisory_sources" ADD COLUMN "last_error_params" JSONB;
ALTER TABLE "advisory_sources"
  ADD CONSTRAINT "advisory_sources_last_error_params_object" CHECK ("last_error_params" IS NULL OR (jsonb_typeof("last_error_params") = 'object' AND octet_length("last_error_params"::text) <= 1024));
