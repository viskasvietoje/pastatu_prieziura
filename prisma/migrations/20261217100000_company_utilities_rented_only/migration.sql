-- Kas rašo buto komunalinių sąskaitą: varnelės buto nustatymuose.
ALTER TABLE "Unit" ADD COLUMN "invoiceCompanyIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Įmonė, kuri komunalines rašo tik pažymėtiems butams (pvz. UAB E47).
ALTER TABLE "Company" ADD COLUMN "utilitiesRentedOnly" BOOLEAN NOT NULL DEFAULT false;

-- Rent-only companies (no utilities series yet) write utilities only for ticked units.
UPDATE "Company" SET "utilitiesRentedOnly" = true
WHERE "rentEnabled" = true AND "seriesRented" IS NULL AND "seriesSold" IS NULL;
