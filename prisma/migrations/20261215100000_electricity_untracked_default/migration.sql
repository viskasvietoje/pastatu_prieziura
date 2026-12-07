-- Electricity is followed only for the few units that need it: off by default.
ALTER TABLE "Unit" ALTER COLUMN "trackElectricity" SET DEFAULT false;

-- Fontanų Namai units were imported with it on; there only a few need it.
UPDATE "Unit" SET "trackElectricity" = false
 WHERE "buildingId" IN (SELECT "id" FROM "Building" WHERE "name" ILIKE 'fontan%');
