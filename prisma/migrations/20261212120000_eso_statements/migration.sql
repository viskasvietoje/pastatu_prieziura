-- ESO statements are uploaded in Tiekėjai and kept, so their scan can be opened later.
CREATE TABLE "EsoStatement" (
    "id" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "fileHash" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "pdfKey" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "series" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "uploadedByName" TEXT NOT NULL,
    CONSTRAINT "EsoStatement_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "EsoStatement_buildingId_fileHash_key" ON "EsoStatement"("buildingId", "fileHash");
CREATE INDEX "EsoStatement_buildingId_year_month_idx" ON "EsoStatement"("buildingId", "year", "month");
ALTER TABLE "EsoStatement" ADD CONSTRAINT "EsoStatement_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ESO import is now part of uploading supplier invoices.
UPDATE "Role" SET "canManageSuppliers" = true, "canViewSuppliers" = true WHERE "canImportEso" = true;
