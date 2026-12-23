-- "Sunucu bağla" (ADR-082): servers that pull one branch of one repository
-- with a read-only deploy token, and the one-time codes that set them up.
-- Only the SHA-256 of tokens and codes is stored.

-- CreateTable
CREATE TABLE "deploy_targets" (
    "id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "directory" TEXT NOT NULL,
    "command" TEXT NOT NULL DEFAULT '',
    "token_prefix" TEXT NOT NULL,
    "token_hash" BYTEA NOT NULL,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    "last_seen_at" TIMESTAMPTZ(6),
    "last_deployed_at" TIMESTAMPTZ(6),
    "last_deployed_sha" TEXT,
    "last_status" TEXT,
    "last_failure" TEXT,

    CONSTRAINT "deploy_targets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deploy_link_codes" (
    "id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "code_hash" BYTEA NOT NULL,
    "branch" TEXT NOT NULL,
    "directory" TEXT NOT NULL,
    "command" TEXT NOT NULL DEFAULT '',
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "deploy_link_codes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "deploy_targets_token_hash_key" ON "deploy_targets"("token_hash");

-- CreateIndex
CREATE INDEX "deploy_targets_repository_id_idx" ON "deploy_targets"("repository_id");

-- CreateIndex
CREATE UNIQUE INDEX "deploy_link_codes_code_hash_key" ON "deploy_link_codes"("code_hash");

-- CreateIndex
CREATE INDEX "deploy_link_codes_repository_id_idx" ON "deploy_link_codes"("repository_id");

-- CreateIndex
CREATE INDEX "deploy_link_codes_expires_at_idx" ON "deploy_link_codes"("expires_at");

-- AddForeignKey
ALTER TABLE "deploy_targets" ADD CONSTRAINT "deploy_targets_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deploy_targets" ADD CONSTRAINT "deploy_targets_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deploy_link_codes" ADD CONSTRAINT "deploy_link_codes_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deploy_link_codes" ADD CONSTRAINT "deploy_link_codes_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "deploy_targets" ADD CONSTRAINT "deploy_targets_last_status_check"
  CHECK ("last_status" IS NULL OR "last_status" IN ('SUCCESS', 'FAILURE'));
ALTER TABLE "deploy_targets" ADD CONSTRAINT "deploy_targets_last_failure_check"
  CHECK ("last_failure" IS NULL OR "last_failure" IN ('fetch_failed', 'checkout_failed', 'command_failed'));
