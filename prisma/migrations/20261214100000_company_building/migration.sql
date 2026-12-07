-- DropIndex
DROP INDEX "Company_organizationId_name_key";

-- AlterTable
ALTER TABLE "Company" ADD COLUMN     "buildingId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Company_organizationId_buildingId_name_key" ON "Company"("organizationId", "buildingId", "name");

-- AddForeignKey
ALTER TABLE "Company" ADD CONSTRAINT "Company_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- UAB Ka29 and UAB Romvista as set up so far are Monopolio Namai's: other
-- buildings (Fontanų Namai) get their own companies, units and debts.
UPDATE "Company" c SET "buildingId" = b."id"
FROM (
  SELECT DISTINCT ON ("organizationId") "id", "organizationId"
  FROM "Building" WHERE "name" ILIKE 'monopolio%'
  ORDER BY "organizationId", "createdAt"
) b
WHERE c."organizationId" = b."organizationId" AND c."buildingId" IS NULL;
