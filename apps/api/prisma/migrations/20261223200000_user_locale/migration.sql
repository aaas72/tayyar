-- Interface language of an account (ADR-084): e-mails and server messages
-- follow it. NULL means the person has not chosen one (installation default).
ALTER TABLE "users" ADD COLUMN "locale" TEXT;
ALTER TABLE "users" ADD CONSTRAINT "users_locale_check" CHECK ("locale" IS NULL OR "locale" IN ('tr', 'en'));
