-- Priskirtas šilumos kiekis karštam vandeniui ruošti.
ALTER TYPE "BillingService" ADD VALUE 'HOT_WATER_HEAT';

-- Įmonės paslaugos: koeficientas, kitas tarifų stulpelis, kiekis iš Miesto gijų sąskaitos.
ALTER TABLE "CompanyService" ADD COLUMN "factor" DOUBLE PRECISION;
ALTER TABLE "CompanyService" ADD COLUMN "priceTariff" TEXT;
ALTER TABLE "CompanyService" ADD COLUMN "fromHeatInvoice" BOOLEAN NOT NULL DEFAULT false;

-- Miesto gijų sąskaitos detalizacija: butų šilumos kiekiai.
CREATE TABLE "HeatAllocation" (
    "id" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "heatingKwh" DOUBLE PRECISION,
    "hotWaterHeatKwh" DOUBLE PRECISION,
    "commonKwh" DOUBLE PRECISION,
    "lossesKwh" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "HeatAllocation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "HeatAllocation_unitId_year_month_key" ON "HeatAllocation"("unitId", "year", "month");
ALTER TABLE "HeatAllocation" ADD CONSTRAINT "HeatAllocation_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE CASCADE ON UPDATE CASCADE;
