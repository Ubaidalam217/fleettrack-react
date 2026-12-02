-- Client, 2026-12-02: every lasting event shows where it started and ended and the
-- distance covered during it. Additive only: three nullable columns, no backfill.
-- AlterTable
ALTER TABLE "AlertEvent" ADD COLUMN     "distanceKm" DOUBLE PRECISION,
ADD COLUMN     "endLat" DOUBLE PRECISION,
ADD COLUMN     "endLng" DOUBLE PRECISION;
