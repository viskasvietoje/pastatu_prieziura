-- Several invoices of one supplier for a month (summed).
ALTER TABLE "SupplierInvoice" ADD COLUMN "docKey" TEXT NOT NULL DEFAULT '';
DROP INDEX "SupplierInvoice_buildingId_supplier_year_month_buyer_key";
CREATE UNIQUE INDEX "SupplierInvoice_buildingId_supplier_year_month_buyer_docKey_key" ON "SupplierInvoice"("buildingId", "supplier", "year", "month", "buyer", "docKey");
