-- Phase 14 (ADR-065 §1): repository templates. NULL = not a template.
CREATE TYPE "TemplateScope" AS ENUM ('MEMBERS', 'EVERYONE');

ALTER TABLE "repositories" ADD COLUMN "template_scope" "TemplateScope";
