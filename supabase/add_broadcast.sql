-- ============================================================
-- EQUALS UNISEX SALON — Drip Broadcast table (additive, safe on live DB)
-- Run once in Supabase SQL Editor. Idempotent.
-- ============================================================

DO $$ BEGIN
  CREATE TYPE "BroadcastStatus" AS ENUM ('RUNNING','PAUSED','COMPLETED','CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "BroadcastCampaign" (
  "id"               TEXT PRIMARY KEY,
  "key"              TEXT NOT NULL UNIQUE,
  "label"            TEXT NOT NULL DEFAULT 'Offer broadcast',
  "message"          TEXT NOT NULL,
  "status"           "BroadcastStatus" NOT NULL DEFAULT 'RUNNING',
  "dailyCap"         INTEGER NOT NULL DEFAULT 250,
  "startHourIST"     INTEGER NOT NULL DEFAULT 10,
  "endHourIST"       INTEGER NOT NULL DEFAULT 20,
  "consecutiveFails" INTEGER NOT NULL DEFAULT 0,
  "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt"      TIMESTAMP(3)
);

CREATE INDEX IF NOT EXISTS "BroadcastCampaign_status_idx" ON "BroadcastCampaign"("status");

-- Verify:
-- SELECT * FROM "BroadcastCampaign";
