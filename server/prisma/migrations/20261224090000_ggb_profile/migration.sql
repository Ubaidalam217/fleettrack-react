-- Company profile per GGB (2026-12-24): the identity a Group Global Admin's
-- account prints on its ERP documents (legal name, address, TRN, bank block,
-- contacts, logo, stamp, signature and signatory). Edited by a Super Admin only (routes/ggbProfile.js) and sent
-- to the ERP in the /api/erp/verify and /api/erp/redeem answers.
--
-- Also: ERP access is for GGB_ADMIN accounts only from now on. Any other
-- non-Super-Admin account that still has the flag on is switched off here
-- (lib/erpAccess.js already reads it as off). Its ERP role and modules are left
-- as they are; nothing reads them while access is off.
--
-- Idempotent: the table and index are IF NOT EXISTS, the foreign key ignores a
-- duplicate, and the UPDATE changes nothing the second time.

CREATE TABLE IF NOT EXISTS "GgbProfile" (
    "ggbId" TEXT NOT NULL,
    "legalName" TEXT,
    "legalForm" TEXT,
    "addressLine1" TEXT,
    "addressLine2" TEXT,
    "city" TEXT,
    "country" TEXT,
    "trn" TEXT,
    "bankName" TEXT,
    "bankAccountNumber" TEXT,
    "bankSwift" TEXT,
    "bankIban" TEXT,
    "bankCurrency" TEXT,
    "tel" TEXT,
    "poBox" TEXT,
    "email" TEXT,
    "website" TEXT,
    "logoMime" TEXT,
    "logoData" BYTEA,
    "logoWidth" INTEGER,
    "logoHeight" INTEGER,
    "logoSha256" TEXT,
    "stampMime" TEXT,
    "stampData" BYTEA,
    "stampWidth" INTEGER,
    "stampHeight" INTEGER,
    "stampSha256" TEXT,
    "signatureMime" TEXT,
    "signatureData" BYTEA,
    "signatureWidth" INTEGER,
    "signatureHeight" INTEGER,
    "signatureSha256" TEXT,
    "signatoryName" TEXT,
    "signatoryTitle" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT,

    CONSTRAINT "GgbProfile_pkey" PRIMARY KEY ("ggbId")
);

DO $$ BEGIN
  ALTER TABLE "GgbProfile" ADD CONSTRAINT "GgbProfile_ggbId_fkey"
    FOREIGN KEY ("ggbId") REFERENCES "Ggb"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

UPDATE "User"
SET "erpAccess" = false
WHERE "erpAccess" = true
  AND "role" NOT IN ('GGB_ADMIN', 'SUPER_ADMIN');
