-- Dviejų tarifų elektros skaitliukai: naktinio tarifo parodymas.
ALTER TABLE "MeterReading" ADD COLUMN "electricityNight" DOUBLE PRECISION;
ALTER TABLE "Unit" ADD COLUMN "electricityTwoZone" BOOLEAN NOT NULL DEFAULT false;
