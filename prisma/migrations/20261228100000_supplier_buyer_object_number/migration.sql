-- Supplier invoices per buyer company; Enefit lines.
ALTER TABLE "SupplierInvoice" ADD COLUMN "buyer" TEXT NOT NULL DEFAULT '';
ALTER TABLE "SupplierInvoice" ADD COLUMN "lines" JSONB;
DROP INDEX "SupplierInvoice_buildingId_supplier_year_month_key";
CREATE UNIQUE INDEX "SupplierInvoice_buildingId_supplier_year_month_buyer_key" ON "SupplierInvoice"("buildingId", "supplier", "year", "month", "buyer");

ALTER TABLE "Company" ADD COLUMN "supplierBuyer" BOOLEAN NOT NULL DEFAULT false;

-- ESO object number apart from the meter number: what was kept as „Skaitliuko nr.“
-- but is a plain object number (digits only, e.g. 12291589) moves over.
ALTER TABLE "Unit" ADD COLUMN "objectNumber" TEXT;
UPDATE "Unit" SET "objectNumber" = trim("meterNumber"), "meterNumber" = NULL
WHERE "meterNumber" ~ '^\s*\d{5,10}\s*$';
