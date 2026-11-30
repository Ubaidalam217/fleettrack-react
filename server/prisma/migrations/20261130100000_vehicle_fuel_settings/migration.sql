-- Lead / client, 2026-11-30: each vehicle's own fuel limits (fill / drain threshold, expected
-- consumption and tolerance) and the history of their changes. Additive only: two new tables.
-- CreateTable
CREATE TABLE "VehicleFuelSetting" (
    "vehicleId" TEXT NOT NULL,
    "fillThresholdL" DOUBLE PRECISION,
    "drainThresholdL" DOUBLE PRECISION,
    "expectedLPer100Km" DOUBLE PRECISION,
    "tolerancePct" DOUBLE PRECISION,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" TEXT,
    "updatedByName" TEXT,

    CONSTRAINT "VehicleFuelSetting_pkey" PRIMARY KEY ("vehicleId")
);

-- CreateTable
CREATE TABLE "VehicleFuelSettingChange" (
    "id" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "before" JSONB NOT NULL DEFAULT '{}',
    "after" JSONB NOT NULL DEFAULT '{}',
    "byId" TEXT,
    "byName" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VehicleFuelSettingChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VehicleFuelSettingChange_vehicleId_at_idx" ON "VehicleFuelSettingChange"("vehicleId", "at");

-- AddForeignKey
ALTER TABLE "VehicleFuelSetting" ADD CONSTRAINT "VehicleFuelSetting_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VehicleFuelSettingChange" ADD CONSTRAINT "VehicleFuelSettingChange_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

