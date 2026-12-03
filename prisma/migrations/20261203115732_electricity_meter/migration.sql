-- AlterTable
ALTER TABLE "MeterReading" ADD COLUMN     "electricityLegacy" BOOLEAN NOT NULL DEFAULT false;

-- Everything stored so far (Google Sheets import, manual entries) was a
-- month's consumption, not a meter reading.
UPDATE "MeterReading" SET "electricityLegacy" = true WHERE "electricity" IS NOT NULL;
