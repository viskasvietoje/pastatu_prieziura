-- CreateEnum
CREATE TYPE "ServiceBasis" AS ENUM ('CONSUMPTION', 'AREA', 'MONTHLY');

-- CreateEnum
CREATE TYPE "ServiceScope" AS ENUM ('UNIT_LINE', 'ELECTRICITY', 'ALL');

-- CreateTable
CREATE TABLE "CompanyService" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "service" "BillingService" NOT NULL,
    "name" TEXT NOT NULL,
    "unitLabel" TEXT NOT NULL,
    "basis" "ServiceBasis" NOT NULL,
    "scope" "ServiceScope" NOT NULL,
    "priceMicro" INTEGER,
    "priceDecimals" INTEGER NOT NULL DEFAULT 2,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompanyService_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CompanyService_companyId_service_key" ON "CompanyService"("companyId", "service");

-- AddForeignKey
ALTER TABLE "CompanyService" ADD CONSTRAINT "CompanyService_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- UAB Ka29 (komunalinės): eilutės tokia tvarka sąskaitoje.
INSERT INTO "CompanyService" ("id","companyId","sortOrder","service","name","unitLabel","basis","scope","priceMicro","priceDecimals","updatedAt")
SELECT 'cs_' || c."id" || '_' || v.service, c."id", v.sort, v.service::"BillingService", v.name, v.unit, v.basis::"ServiceBasis", v.scope::"ServiceScope", v.price, v.dec, CURRENT_TIMESTAMP
FROM "Company" c, (VALUES
  (1, 'ELECTRICITY', 'Elektra', 'kWh', 'CONSUMPTION', 'UNIT_LINE', NULL::int, 3),
  (2, 'POWER_FEE', 'Galios dedamoji', 'vnt', 'MONTHLY', 'ELECTRICITY', 27450000, 2),
  (3, 'COLD_WATER', 'Šaltas vanduo', 'm³', 'CONSUMPTION', 'UNIT_LINE', NULL, 2),
  (4, 'HOT_WATER', 'Karštas vanduo', 'm³', 'CONSUMPTION', 'UNIT_LINE', NULL, 2),
  (5, 'HEATING', 'Šildymas', 'kWh', 'CONSUMPTION', 'UNIT_LINE', NULL, 3),
  (6, 'METER_FEE', 'Skaitiklio mokestis', 'mėn.', 'MONTHLY', 'UNIT_LINE', NULL, 2)
) AS v(sort, service, name, unit, basis, scope, price, dec)
WHERE c."name" = 'UAB Ka29';

-- UAB Romvista (administravimas): visiems pagal plotą.
INSERT INTO "CompanyService" ("id","companyId","sortOrder","service","name","unitLabel","basis","scope","priceMicro","priceDecimals","updatedAt")
SELECT 'cs_' || c."id" || '_' || v.service, c."id", v.sort, v.service::"BillingService", v.name, v.unit, v.basis::"ServiceBasis", v.scope::"ServiceScope", v.price, v.dec, CURRENT_TIMESTAMP
FROM "Company" c, (VALUES
  (1, 'ADMINISTRATION', 'Administravimo paslaugos', 'm²', 'AREA', 'ALL', 350000, 2),
  (2, 'PARK_MAINTENANCE', 'Parko priežiūra ir ekspl.', 'm²', 'AREA', 'ALL', 120000, 2),
  (3, 'LIFT_MAINTENANCE', 'Lifto priežiūra ir ekspl.', 'm²', 'AREA', 'ALL', 100000, 2),
  (4, 'COMMON_ELECTRICITY', 'Elektra bendroms reikmėms', 'm²', 'AREA', 'ALL', NULL::int, 4),
  (5, 'COMMON_HEATING', 'Šildymas bendroms reikmėms', 'm²', 'AREA', 'ALL', NULL, 4)
) AS v(sort, service, name, unit, basis, scope, price, dec)
WHERE c."name" = 'UAB Romvista';
