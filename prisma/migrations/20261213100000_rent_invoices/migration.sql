-- CreateEnum
CREATE TYPE "InvoiceKind" AS ENUM ('UTILITIES', 'RENT');

-- AlterTable
ALTER TABLE "Company" ADD COLUMN     "rentEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "rentSeriesNoVat" TEXT,
ADD COLUMN     "rentSeriesVat" TEXT;

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "kind" "InvoiceKind" NOT NULL DEFAULT 'UTILITIES';

-- CreateTable
CREATE TABLE "InvoiceSeriesStart" (
    "companyId" TEXT NOT NULL,
    "series" TEXT NOT NULL,
    "lastNumber" INTEGER NOT NULL,
    "updatedByName" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InvoiceSeriesStart_pkey" PRIMARY KEY ("companyId","series")
);

-- CreateTable
CREATE TABLE "RentAgreement" (
    "id" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "name" TEXT NOT NULL DEFAULT 'Patalpų nuoma',
    "amountMilli" INTEGER NOT NULL,
    "vatRate" INTEGER NOT NULL DEFAULT 21,
    "fromMonth" TEXT,
    "toMonth" TEXT,
    "payerType" "UnitOwnerType" NOT NULL DEFAULT 'INDIVIDUAL',
    "payerName" TEXT NOT NULL,
    "payerCode" TEXT,
    "payerVatCode" TEXT,
    "payerAddress" TEXT,
    "invoiceEmail" TEXT,
    "bccEmails" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RentAgreement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RentAgreement_buildingId_companyId_idx" ON "RentAgreement"("buildingId", "companyId");

-- CreateIndex
CREATE UNIQUE INDEX "RentAgreement_unitId_companyId_key" ON "RentAgreement"("unitId", "companyId");

-- AddForeignKey
ALTER TABLE "InvoiceSeriesStart" ADD CONSTRAINT "InvoiceSeriesStart_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentAgreement" ADD CONSTRAINT "RentAgreement_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentAgreement" ADD CONSTRAINT "RentAgreement_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentAgreement" ADD CONSTRAINT "RentAgreement_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Nuomos sąskaitos rašomos tik UAB Ka29 (serijos bus nurodytos vėliau).
UPDATE "Company" SET "rentEnabled" = true WHERE "name" = 'UAB Ka29';
