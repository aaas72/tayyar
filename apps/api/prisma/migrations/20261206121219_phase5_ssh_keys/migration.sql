-- CreateTable
CREATE TABLE "ssh_keys" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "fingerprint_sha256" TEXT NOT NULL,
    "public_key" TEXT NOT NULL,
    "key_type" TEXT NOT NULL,
    "bits" INTEGER,
    "last_used_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ssh_keys_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ssh_keys_fingerprint_sha256_key" ON "ssh_keys"("fingerprint_sha256");

-- CreateIndex
CREATE INDEX "ssh_keys_user_id_idx" ON "ssh_keys"("user_id");

-- AddForeignKey
ALTER TABLE "ssh_keys" ADD CONSTRAINT "ssh_keys_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand-written part (DATABASE_DESIGN §6.1 step 4): CHECK constraints are not
-- part of Prisma's drift model.
-- ---------------------------------------------------------------------------

-- Fingerprints as `ssh-keygen -l` prints them; the key text is "<type> <base64>"
-- (no comment, no options); supported types only (ADR-040).
ALTER TABLE "ssh_keys"
  ADD CONSTRAINT "ssh_keys_fingerprint_format"
    CHECK ("fingerprint_sha256" ~ '^SHA256:[A-Za-z0-9+/]{43}$'),
  ADD CONSTRAINT "ssh_keys_public_key_format"
    CHECK ("public_key" ~ '^[a-z0-9@.-]+ [A-Za-z0-9+/]+={0,2}$' AND length("public_key") <= 16384),
  ADD CONSTRAINT "ssh_keys_key_type"
    CHECK ("key_type" IN ('ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521',
                          'sk-ssh-ed25519@openssh.com', 'sk-ecdsa-sha2-nistp256@openssh.com', 'ssh-rsa')),
  ADD CONSTRAINT "ssh_keys_title_length"
    CHECK (length("title") BETWEEN 1 AND 100);
