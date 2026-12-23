-- Phase 9: e-mail outbox and notification preference (ADR-048).

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "email_notifications" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "email_outbox" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "template" TEXT NOT NULL,
    "recipient_id" UUID,
    "to_address" TEXT NOT NULL,
    "payload" JSONB,
    "secret" BYTEA,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "sent_at" TIMESTAMPTZ(6),

    CONSTRAINT "email_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "email_outbox_status_next_attempt_at_idx" ON "email_outbox"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "email_outbox_created_at_idx" ON "email_outbox"("created_at");

-- CreateIndex
CREATE INDEX "email_outbox_recipient_id_template_created_at_idx" ON "email_outbox"("recipient_id", "template", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_recipient_id_fkey" FOREIGN KEY ("recipient_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_status_check"
  CHECK ("status" IN ('PENDING', 'SENT', 'FAILED'));
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_attempts_check"
  CHECK ("attempts" BETWEEN 0 AND 5);
-- A sent row keeps no body and no secret (ADR-048 §3).
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_sent_check"
  CHECK ("status" <> 'SENT' OR ("sent_at" IS NOT NULL AND "payload" IS NULL AND "secret" IS NULL));
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_address_check"
  CHECK (length("to_address") BETWEEN 3 AND 320 AND "to_address" !~ '[\s<>,;]');
