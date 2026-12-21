-- ERP sign-in with the FleetmaxX login (2026-12-13). A Super Admin decides,
-- per account, whether it may open the ERP and with which role and modules;
-- the ERP asks POST /api/erp/verify at each of its sign-ins.
--
-- Additive and idempotent. Every existing account starts with ERP access off.
-- "erpClientIds" is reserved for phase 2 (company-restricted ERP client users)
-- and is neither read nor written yet.

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "erpAccess" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "erpRole" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "erpModules" JSONB;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "erpClientIds" JSONB;
