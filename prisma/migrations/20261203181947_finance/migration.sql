-- CreateEnum
CREATE TYPE "BillingService" AS ENUM ('ELECTRICITY', 'POWER_FEE', 'HOT_WATER', 'COLD_WATER', 'METER_FEE', 'HEATING', 'OTHER');

-- CreateEnum
CREATE TYPE "ServiceLineKind" AS ENUM ('COMMON', 'INDIVIDUAL');

-- CreateEnum
CREATE TYPE "InvoiceSource" AS ENUM ('APP', 'LEGACY_APP', 'SHEETS');

-- CreateEnum
CREATE TYPE "InvoiceStatus" AS ENUM ('DRAFT', 'ISSUED', 'SENT');

-- CreateEnum
CREATE TYPE "PaymentSource" AS ENUM ('BANK', 'MANUAL', 'LEGACY_APP', 'SHEETS');

-- AlterTable
ALTER TABLE "Role" ADD COLUMN     "canManageFinance" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "canManageTariffs" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "canViewFinance" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Unit" ADD COLUMN     "addressNumber" TEXT,
ADD COLUMN     "bccEmails" TEXT[],
ADD COLUMN     "invoiceEmail" TEXT,
ADD COLUMN     "issueInvoice" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "legacyApartmentId" INTEGER,
ADD COLUMN     "ownerAddress" TEXT;

-- CreateTable
CREATE TABLE "UnitServiceLine" (
    "id" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "name" TEXT NOT NULL,
    "unitLabel" TEXT NOT NULL,
    "service" "BillingService" NOT NULL,
    "kind" "ServiceLineKind" NOT NULL,
    "quantity" DOUBLE PRECISION,
    "priceMicro" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UnitServiceLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TariffMonth" (
    "id" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "coldWaterMicro" INTEGER,
    "hotWaterMicro" INTEGER,
    "heatingMicro" INTEGER,
    "electricityMicro" INTEGER,
    "meterFeeMicro" INTEGER,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TariffMonth_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Invoice" (
    "id" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "series" TEXT,
    "number" INTEGER,
    "issueDate" TIMESTAMP(3),
    "dueDate" TIMESTAMP(3),
    "vatRate" INTEGER,
    "totalMilli" INTEGER NOT NULL,
    "vatMilli" INTEGER NOT NULL,
    "grandTotalMilli" INTEGER NOT NULL,
    "openingBalanceMilli" INTEGER NOT NULL DEFAULT 0,
    "payableMilli" INTEGER NOT NULL,
    "status" "InvoiceStatus" NOT NULL DEFAULT 'ISSUED',
    "source" "InvoiceSource" NOT NULL,
    "pdfKey" TEXT,
    "sentAt" TIMESTAMP(3),
    "sentTo" TEXT,
    "sentError" TEXT,
    "legacyId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Invoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoiceLine" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "name" TEXT NOT NULL,
    "unitLabel" TEXT NOT NULL,
    "service" "BillingService",
    "quantity" DOUBLE PRECISION,
    "priceMicro" INTEGER,
    "sumMilli" INTEGER NOT NULL,
    "note" TEXT,

    CONSTRAINT "InvoiceLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payment" (
    "id" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "unitId" TEXT,
    "invoiceId" TEXT,
    "date" DATE NOT NULL,
    "amountMilli" INTEGER NOT NULL,
    "payer" TEXT,
    "purpose" TEXT,
    "source" "PaymentSource" NOT NULL,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "dedupeKey" TEXT,
    "legacyId" INTEGER,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayerAlias" (
    "id" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayerAlias_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerAdjustment" (
    "id" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "amountMilli" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "imported" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TariffMonth_buildingId_year_month_key" ON "TariffMonth"("buildingId", "year", "month");

-- CreateIndex
CREATE INDEX "Invoice_buildingId_year_month_idx" ON "Invoice"("buildingId", "year", "month");

-- CreateIndex
CREATE INDEX "Invoice_unitId_year_month_idx" ON "Invoice"("unitId", "year", "month");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_buildingId_series_number_key" ON "Invoice"("buildingId", "series", "number");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_buildingId_legacyId_key" ON "Invoice"("buildingId", "legacyId");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_dedupeKey_key" ON "Payment"("dedupeKey");

-- CreateIndex
CREATE INDEX "Payment_buildingId_date_idx" ON "Payment"("buildingId", "date");

-- CreateIndex
CREATE INDEX "Payment_unitId_date_idx" ON "Payment"("unitId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "PayerAlias_buildingId_name_key" ON "PayerAlias"("buildingId", "name");

-- AddForeignKey
ALTER TABLE "UnitServiceLine" ADD CONSTRAINT "UnitServiceLine_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TariffMonth" ADD CONSTRAINT "TariffMonth_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceLine" ADD CONSTRAINT "InvoiceLine_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayerAlias" ADD CONSTRAINT "PayerAlias_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayerAlias" ADD CONSTRAINT "PayerAlias_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerAdjustment" ADD CONSTRAINT "LedgerAdjustment_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerAdjustment" ADD CONSTRAINT "LedgerAdjustment_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE CASCADE ON UPDATE CASCADE;
