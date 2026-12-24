-- Client, 2026-12-24: a vehicle with NO fuel sensor gets its fuel estimated from distance x its expected
-- L/100 km (and is marked "Estimated"). A per-vehicle flag beside the expected consumption. Additive only:
-- one new column, every existing row keeps false (= a vehicle with a sensor, as before).
-- AlterTable
ALTER TABLE "VehicleFuelSetting" ADD COLUMN "noFuelSensor" BOOLEAN NOT NULL DEFAULT false;
