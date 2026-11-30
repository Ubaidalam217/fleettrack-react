-- Lead / client, 2026-11-30: a record of each import of a vehicle's past fuel readings (last 48 h)
-- when it gets its fuel configuration or on demand. Additive only: one new table.
-- CreateTable
CREATE TABLE "FuelBackfill" (
    "id" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "source" TEXT,
    "fromTs" TIMESTAMP(3) NOT NULL,
    "toTs" TIMESTAMP(3) NOT NULL,
    "added" INTEGER NOT NULL DEFAULT 0,
    "newestTs" TIMESTAMP(3),
    "error" TEXT,
    "byName" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FuelBackfill_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FuelBackfill_vehicleId_at_idx" ON "FuelBackfill"("vehicleId", "at");

-- AddForeignKey
ALTER TABLE "FuelBackfill" ADD CONSTRAINT "FuelBackfill_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

