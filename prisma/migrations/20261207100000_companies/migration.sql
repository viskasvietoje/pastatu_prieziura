-- Invoices, payments and balance corrections belong to the company that issued
-- them. Everything so far is UAB Ka29's; UAB Romvista is added for its own ledger.
CREATE TABLE "Company" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Company_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Company_organizationId_name_key" ON "Company"("organizationId", "name");
ALTER TABLE "Company" ADD CONSTRAINT "Company_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "Company" ("id", "organizationId", "name", "sortOrder")
SELECT 'ka29_' || "id", "id", 'UAB Ka29', 0 FROM "Organization";
INSERT INTO "Company" ("id", "organizationId", "name", "sortOrder")
SELECT 'romvista_' || "id", "id", 'UAB Romvista', 1 FROM "Organization";

ALTER TABLE "Invoice" ADD COLUMN "companyId" TEXT;
ALTER TABLE "Payment" ADD COLUMN "companyId" TEXT;
ALTER TABLE "LedgerAdjustment" ADD COLUMN "companyId" TEXT;

UPDATE "Invoice" i SET "companyId" = 'ka29_' || b."organizationId" FROM "Building" b WHERE b."id" = i."buildingId";
UPDATE "Payment" p SET "companyId" = 'ka29_' || b."organizationId" FROM "Building" b WHERE b."id" = p."buildingId";
UPDATE "LedgerAdjustment" a SET "companyId" = 'ka29_' || b."organizationId" FROM "Building" b WHERE b."id" = a."buildingId";

ALTER TABLE "Invoice" ALTER COLUMN "companyId" SET NOT NULL;
ALTER TABLE "Payment" ALTER COLUMN "companyId" SET NOT NULL;
ALTER TABLE "LedgerAdjustment" ALTER COLUMN "companyId" SET NOT NULL;

ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LedgerAdjustment" ADD CONSTRAINT "LedgerAdjustment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

DROP INDEX "Invoice_buildingId_series_number_key";
CREATE UNIQUE INDEX "Invoice_buildingId_companyId_series_number_key" ON "Invoice"("buildingId", "companyId", "series", "number");
