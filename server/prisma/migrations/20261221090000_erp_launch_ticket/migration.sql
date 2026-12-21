-- The sidebar's ERP entry (2026-12-21): one-time tickets that sign a FleetmaxX
-- account straight into the ERP (routes/erpLaunch.js). Only a hash of each
-- ticket is stored. Additive and idempotent; no existing table is changed.

CREATE TABLE IF NOT EXISTS "ErpLaunchTicket" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpLaunchTicket_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ErpLaunchTicket_tokenHash_key" ON "ErpLaunchTicket"("tokenHash");
CREATE INDEX IF NOT EXISTS "ErpLaunchTicket_userId_idx" ON "ErpLaunchTicket"("userId");
CREATE INDEX IF NOT EXISTS "ErpLaunchTicket_expiresAt_idx" ON "ErpLaunchTicket"("expiresAt");

DO $$ BEGIN
  ALTER TABLE "ErpLaunchTicket" ADD CONSTRAINT "ErpLaunchTicket_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
