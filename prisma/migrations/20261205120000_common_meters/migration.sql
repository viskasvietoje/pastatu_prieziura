-- AlterTable
ALTER TABLE "Building" ADD COLUMN     "totalArea" DOUBLE PRECISION;

-- CreateTable
CREATE TABLE "CommonMeter" (
    "id" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "esoObjectNumber" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommonMeter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommonMeterReading" (
    "id" TEXT NOT NULL,
    "meterId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "electricity" DOUBLE PRECISION NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommonMeterReading_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CommonMeter_buildingId_name_key" ON "CommonMeter"("buildingId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "CommonMeterReading_meterId_year_month_key" ON "CommonMeterReading"("meterId", "year", "month");

-- AddForeignKey
ALTER TABLE "CommonMeter" ADD CONSTRAINT "CommonMeter_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommonMeterReading" ADD CONSTRAINT "CommonMeterReading_meterId_fkey" FOREIGN KEY ("meterId") REFERENCES "CommonMeter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

