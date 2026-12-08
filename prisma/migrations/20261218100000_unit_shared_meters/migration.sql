-- Bendras vandens skaitliukas ir elektros skaitliukas „minus“ kita patalpa.
ALTER TABLE "Unit" ADD COLUMN "waterShareOfUnitId" TEXT;
ALTER TABLE "Unit" ADD COLUMN "waterSharePercent" INTEGER;
ALTER TABLE "Unit" ADD COLUMN "electricityMinusUnitId" TEXT;
