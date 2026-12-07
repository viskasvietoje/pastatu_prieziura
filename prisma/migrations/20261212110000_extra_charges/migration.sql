-- Extra invoice lines for chosen months (Tarifai → „+“).
CREATE TYPE "ExtraChargeTarget" AS ENUM ('ALL', 'SECTION', 'UNIT');

CREATE TABLE "ExtraCharge" (
    "id" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "basis" "ServiceBasis" NOT NULL,
    "unitLabel" TEXT NOT NULL,
    "priceMicro" INTEGER NOT NULL,
    "target" "ExtraChargeTarget" NOT NULL,
    "section" TEXT,
    "unitId" TEXT,
    "fromMonth" TEXT NOT NULL,
    "toMonth" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdByName" TEXT NOT NULL,
    CONSTRAINT "ExtraCharge_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ExtraCharge_buildingId_companyId_idx" ON "ExtraCharge"("buildingId", "companyId");

ALTER TABLE "ExtraCharge" ADD CONSTRAINT "ExtraCharge_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ExtraCharge" ADD CONSTRAINT "ExtraCharge_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ExtraCharge" ADD CONSTRAINT "ExtraCharge_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE CASCADE ON UPDATE CASCADE;
