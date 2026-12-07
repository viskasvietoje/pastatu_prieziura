-- Bank statements and hand-entered payments get permissions of their own;
-- roles that could manage finances keep both.
ALTER TABLE "Role" ADD COLUMN "canImportBank" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Role" ADD COLUMN "canAddPayments" BOOLEAN NOT NULL DEFAULT false;
UPDATE "Role" SET "canImportBank" = "canManageFinance", "canAddPayments" = "canManageFinance";
