-- CreateTable
CREATE TABLE "ElectricityMonth" (
    "id" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "esoMilli" INTEGER,
    "powerFeeMilli" INTEGER,
    "supplierMilli" INTEGER,
    "apartmentsKwh" INTEGER,
    "commonKwh" INTEGER,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ElectricityMonth_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ElectricityMonth_buildingId_year_month_key" ON "ElectricityMonth"("buildingId", "year", "month");

-- AddForeignKey
ALTER TABLE "ElectricityMonth" ADD CONSTRAINT "ElectricityMonth_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

