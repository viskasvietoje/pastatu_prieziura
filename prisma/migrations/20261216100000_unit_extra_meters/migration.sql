-- Kito buto papildomi skaitliukai (sujungti butai).
ALTER TABLE "Unit" ADD COLUMN "meterOfUnitId" TEXT;
ALTER TABLE "Unit" ADD CONSTRAINT "Unit_meterOfUnitId_fkey" FOREIGN KEY ("meterOfUnitId") REFERENCES "Unit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
