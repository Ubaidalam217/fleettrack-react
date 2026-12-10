-- Client, 2026-12-10: a geo zone can be shared with other Business Groups, and
-- every zone shows who created it. Additive and idempotent; no backfill (zones
-- made before this show no creator rather than a guessed one).

ALTER TABLE "Geofence" ADD COLUMN IF NOT EXISTS "createdById" TEXT;
ALTER TABLE "Geofence" ADD COLUMN IF NOT EXISTS "createdByName" TEXT;

CREATE INDEX IF NOT EXISTS "Geofence_createdById_idx" ON "Geofence"("createdById");

DO $$ BEGIN
  ALTER TABLE "Geofence" ADD CONSTRAINT "Geofence_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "GeofenceShare" (
    "geofenceId" TEXT NOT NULL,
    "bgId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GeofenceShare_pkey" PRIMARY KEY ("geofenceId","bgId")
);

CREATE INDEX IF NOT EXISTS "GeofenceShare_bgId_idx" ON "GeofenceShare"("bgId");

DO $$ BEGIN
  ALTER TABLE "GeofenceShare" ADD CONSTRAINT "GeofenceShare_geofenceId_fkey"
    FOREIGN KEY ("geofenceId") REFERENCES "Geofence"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "GeofenceShare" ADD CONSTRAINT "GeofenceShare_bgId_fkey"
    FOREIGN KEY ("bgId") REFERENCES "BusinessGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
