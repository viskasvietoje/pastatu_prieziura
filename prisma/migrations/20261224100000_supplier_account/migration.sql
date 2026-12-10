-- A supplier's client code → the building its invoices belong to.
CREATE TABLE "SupplierAccount" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "supplier" "Supplier" NOT NULL,
    "code" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SupplierAccount_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SupplierAccount_organizationId_supplier_code_key" ON "SupplierAccount"("organizationId", "supplier", "code");
ALTER TABLE "SupplierAccount" ADD CONSTRAINT "SupplierAccount_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SupplierAccount" ADD CONSTRAINT "SupplierAccount_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Learnt from the invoices already uploaded: done in the app on the next upload.
