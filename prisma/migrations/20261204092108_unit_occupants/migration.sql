-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "occupantId" TEXT;

-- AlterTable
ALTER TABLE "LedgerAdjustment" ADD COLUMN     "occupantId" TEXT;

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "occupantId" TEXT;

-- CreateTable
CREATE TABLE "UnitOccupant" (
    "id" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "fromYear" INTEGER NOT NULL,
    "fromMonth" INTEGER NOT NULL,
    "occupancyStatus" "UnitOccupancyStatus" NOT NULL,
    "name" TEXT,
    "ownerType" "UnitOwnerType" NOT NULL DEFAULT 'INDIVIDUAL',
    "companyCode" TEXT,
    "vatCode" TEXT,
    "address" TEXT,
    "invoiceEmail" TEXT,
    "bccEmails" TEXT[],
    "phone" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UnitOccupant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "UnitOccupant_unitId_fromYear_fromMonth_key" ON "UnitOccupant"("unitId", "fromYear", "fromMonth");

-- AddForeignKey
ALTER TABLE "UnitOccupant" ADD CONSTRAINT "UnitOccupant_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_occupantId_fkey" FOREIGN KEY ("occupantId") REFERENCES "UnitOccupant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_occupantId_fkey" FOREIGN KEY ("occupantId") REFERENCES "UnitOccupant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerAdjustment" ADD CONSTRAINT "LedgerAdjustment_occupantId_fkey" FOREIGN KEY ("occupantId") REFERENCES "UnitOccupant"("id") ON DELETE SET NULL ON UPDATE CASCADE;
