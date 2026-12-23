-- "Bilgisayarını bağla" (ADR-080): one-time codes a signed-in user exchanges
-- from a terminal for an access token of that computer. Only the SHA-256 of
-- the code is stored; rows go with the user.

-- CreateTable
CREATE TABLE "device_link_codes" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "code_hash" BYTEA NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "device_link_codes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "device_link_codes_code_hash_key" ON "device_link_codes"("code_hash");

-- CreateIndex
CREATE INDEX "device_link_codes_user_id_idx" ON "device_link_codes"("user_id");

-- CreateIndex
CREATE INDEX "device_link_codes_expires_at_idx" ON "device_link_codes"("expires_at");

-- AddForeignKey
ALTER TABLE "device_link_codes" ADD CONSTRAINT "device_link_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
