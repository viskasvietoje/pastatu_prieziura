-- More permissions, one per area; each new one starts from what covered it before.
ALTER TABLE "Role"
  ADD COLUMN "canManageBuildings" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "canViewReadings" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "canViewTariffs" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "canViewSuppliers" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "canManageSuppliers" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "canImportEso" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "canViewAuditLog" BOOLEAN NOT NULL DEFAULT false;

UPDATE "Role" SET
  "canManageBuildings" = "canManageUnits",
  "canViewReadings" = "canViewData",
  "canViewTariffs" = "canViewFinance" OR "canManageTariffs",
  "canViewSuppliers" = "canViewFinance",
  "canManageSuppliers" = "canManageFinance",
  "canImportEso" = "isSystem",
  "canViewAuditLog" = "isSystem",
  -- Locked months were the administrator's only.
  "canApproveReadings" = "isSystem";

-- Nothing used it.
ALTER TABLE "Role" DROP COLUMN "canExportData";
