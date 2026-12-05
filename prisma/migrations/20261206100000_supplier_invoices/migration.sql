-- CreateEnum
CREATE TYPE "Supplier" AS ENUM ('ESO', 'ENEFIT', 'MIESTO_GIJOS', 'VILNIAUS_VANDENYS');

-- CreateTable
CREATE TABLE "SupplierInvoice" (
    "id" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "supplier" "Supplier" NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "number" TEXT,
    "issueDate" DATE,
    "netMilli" INTEGER NOT NULL,
    "vatMilli" INTEGER NOT NULL,
    "totalMilli" INTEGER NOT NULL,
    "powerFeeNetMilli" INTEGER,
    "kwh" INTEGER,
    "pdfKey" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupplierInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SupplierInvoice_buildingId_supplier_year_month_key" ON "SupplierInvoice"("buildingId", "supplier", "year", "month");
CREATE INDEX "SupplierInvoice_buildingId_year_month_idx" ON "SupplierInvoice"("buildingId", "year", "month");

-- AddForeignKey
ALTER TABLE "SupplierInvoice" ADD CONSTRAINT "SupplierInvoice_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The „Elektra“ sheet's amounts (with VAT) become ESO and Enefit invoices; VAT is worked out (21 %).
INSERT INTO "SupplierInvoice" ("id", "buildingId", "supplier", "year", "month", "netMilli", "vatMilli", "totalMilli", "powerFeeNetMilli", "kwh", "note", "updatedAt")
SELECT gen_random_uuid()::text, "buildingId", 'ESO', "year", "month",
       (ROUND("esoMilli" / 1.21 / 10) * 10)::int,
       "esoMilli" - (ROUND("esoMilli" / 1.21 / 10) * 10)::int,
       "esoMilli",
       CASE WHEN "powerFeeMilli" IS NULL THEN NULL ELSE (ROUND("powerFeeMilli" / 1.21 / 10) * 10)::int END,
       CASE WHEN "apartmentsKwh" IS NULL AND "commonKwh" IS NULL THEN NULL ELSE COALESCE("apartmentsKwh", 0) + COALESCE("commonKwh", 0) END,
       'Iš „Elektra“ lapo, PVM apskaičiuotas', CURRENT_TIMESTAMP
FROM "ElectricityMonth" WHERE "esoMilli" IS NOT NULL;

INSERT INTO "SupplierInvoice" ("id", "buildingId", "supplier", "year", "month", "netMilli", "vatMilli", "totalMilli", "note", "updatedAt")
SELECT gen_random_uuid()::text, "buildingId", 'ENEFIT', "year", "month",
       (ROUND("supplierMilli" / 1.21 / 10) * 10)::int,
       "supplierMilli" - (ROUND("supplierMilli" / 1.21 / 10) * 10)::int,
       "supplierMilli",
       'Iš „Elektra“ lapo, PVM apskaičiuotas', CURRENT_TIMESTAMP
FROM "ElectricityMonth" WHERE "supplierMilli" IS NOT NULL;

-- AlterTable
ALTER TABLE "ElectricityMonth" DROP COLUMN "esoMilli",
DROP COLUMN "powerFeeMilli",
DROP COLUMN "supplierMilli";
