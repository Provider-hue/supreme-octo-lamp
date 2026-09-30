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

-- 7. MessageKind enum (2026-09-27 fix): P1 DDL created messageType as TEXT while
--    prisma/schema.prisma declares enum MessageKind -> every Prisma query cast to
--    "public.MessageKind" failed with 42704, fail-closed gate blocked all sends.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'MessageKind') THEN
    EXECUTE 'CREATE TYPE "MessageKind" AS ENUM (''MARKETING'',''TRANSACTIONAL'',''CUSTOMER_INITIATED'')';
  END IF;
END $$;

ALTER TABLE "MessageLog" ALTER COLUMN "messageType" DROP DEFAULT;
ALTER TABLE "MessageLog" ALTER COLUMN "messageType" TYPE "MessageKind" USING "messageType"::"MessageKind";
ALTER TABLE "MessageLog" ALTER COLUMN "messageType" SET DEFAULT 'TRANSACTIONAL'::"MessageKind";

-- Verify:
-- SELECT column_name FROM information_schema.columns WHERE table_name='User' AND column_name LIKE 'marketing%';
-- SELECT indexname FROM pg_indexes WHERE tablename='MessageLog';
-- SELECT count(*) FROM "MessageLog" WHERE "messageType" = 'MARKETING'::"MessageKind";

-- =====================================================================
-- 8. PRESENTATION AUDIT (2026-09-29) � verification record, no new drift
-- =====================================================================
-- Verified DB <-> prisma/schema.prisma: all 8 tables/columns/types/nullability/
-- defaults match; enums MessageTrigger/MessageStatus/MessageKind/BroadcastStatus
-- values identical; PKs, FKs (RESTRICT/SET NULL), uniques (User.wpNo,
-- MessageTemplate.key, BroadcastCampaign.key) present; partial unique index
-- MessageLog_campaign_user_sent_unique intact; BroadcastCampaign_status_idx intact.
-- NEVER run `prisma db push`/`prisma migrate dev` (drops partial index; the
-- unused npm "migrate" script was removed from package.json).
-- RLS: all 8 tables ENABLE RLS with no policies (deny-all to anon/authenticated;
-- app connects as postgres which has BYPASSRLS). AppSetting RLS was missing and
-- is now enabled above this record's original DDL (fix applied via MCP).
-- Env: see .env.example (P1 keys MARKETING_STATUS/MESSAGING_STATUS/
-- MARKETING_MIN_INTERVAL_HOURS/MARKETING_MAX_MESSAGES_30D/BROADCAST_DAILY_CAP added).
-- Marketing toggle state at audit: AppSetting.marketingStatus = 'on'.
ALTER TABLE "AppSetting" ENABLE ROW LEVEL SECURITY;

-- =====================================================================
-- 9. AppSetting INCIDENT (2026-09-30, from postgres_logs timeline)
-- =====================================================================
-- 08:19Z coworker MCP (oauth session) ran his 6-statement script on CL too:
--       SKIPPED add (no-op), AppSetting CREATE (no-op), SettingAudit created.
-- 08:25Z user ran undo "Drop the two tables I created" on CL via dashboard:
--       DROP "SettingAudit"; DROP "AppSetting";  <-- AppSetting dropped by mistake
-- 08:50Z restored via CREATE IF NOT EXISTS + ENABLE RLS + marketingStatus=on
--       (structure verified identical; SettingAudit stays dropped = correct).
-- Lesson: project-scoped undo scripts must name the database; never run a
-- coworker's drop list on CL. AppSetting holds marketing toggle + adminAuth.
ALTER TABLE "AppSetting" ENABLE ROW LEVEL SECURITY;
