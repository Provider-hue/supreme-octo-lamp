-- ============================================================
-- EQUALS UNISEX SALON — Offer Banner columns on BroadcastCampaign
-- Run once (idempotent). Additive only — safe on live DB.
-- ============================================================

ALTER TABLE "BroadcastCampaign" ADD COLUMN IF NOT EXISTS "imageData" BYTEA;
ALTER TABLE "BroadcastCampaign" ADD COLUMN IF NOT EXISTS "imageName" TEXT;

-- Verify:
-- SELECT id, "label", status, "imageName", ("imageData" IS NOT NULL) AS has_image FROM "BroadcastCampaign";
