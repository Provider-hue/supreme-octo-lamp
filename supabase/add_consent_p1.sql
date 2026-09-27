-- ============================================================
-- EQUALS UNISEX SALON — P1: consent system, message classification,
-- AppSetting, campaign idempotency index.
-- Idempotent / additive only — safe on live DB. Verified via MCP.
-- ============================================================

-- 1. MessageStatus gains SKIPPED (policy skips, never counted as sends)
ALTER TYPE "MessageStatus" ADD VALUE IF NOT EXISTS 'SKIPPED';

-- 2. User: consent + suppression + frequency fields (fail-closed defaults)
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "marketingOptIn" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "marketingOptedInAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "marketingOptInSource" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "marketingOptOutAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "marketingOptOutReason" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "consentVersion" TEXT DEFAULT 'v1';
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "marketingSuppressed" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "marketingSuppressedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "suppressionReason" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "lastMarketingSentAt" TIMESTAMP(3);

-- 3. MessageLog: message classification (existing rows = TRANSACTIONAL backfill)
ALTER TABLE "MessageLog" ADD COLUMN IF NOT EXISTS "messageType" TEXT NOT NULL DEFAULT 'TRANSACTIONAL';

-- 4. MessageTemplate: classification; offer templates marked MARKETING
ALTER TABLE "MessageTemplate" ADD COLUMN IF NOT EXISTS "templateType" TEXT NOT NULL DEFAULT 'TRANSACTIONAL';
UPDATE "MessageTemplate" SET "templateType" = 'MARKETING'
 WHERE "key" IN ('birthday_wish', 'reengagement_nudge', 'default_offer');

-- 5. AppSetting (marketing kill-switch etc.)
CREATE TABLE IF NOT EXISTS "AppSetting" (
  "key" TEXT NOT NULL,
  "value" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AppSetting_pkey" PRIMARY KEY ("key")
);

-- 6. Campaign idempotency: one SENT per (campaign, user) — partial unique,
--    scoped to drip campaign keys (bc_*) so manual/birthday repeats still work.
CREATE UNIQUE INDEX IF NOT EXISTS "MessageLog_campaign_user_sent_unique"
  ON "MessageLog"("templateName", "userId")
  WHERE "status" = 'SENT' AND "templateName" LIKE 'bc\_%';

-- Verify:
-- SELECT column_name FROM information_schema.columns WHERE table_name='User' AND column_name LIKE 'marketing%';
-- SELECT indexname FROM pg_indexes WHERE tablename='MessageLog';
