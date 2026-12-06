-- Banko išrašų importas: įmonės sąskaitos ir „ne mūsų“ mokėjimai.
ALTER TABLE "Company" ADD COLUMN "ibans" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Payment" ADD COLUMN "ignored" BOOLEAN NOT NULL DEFAULT false;
