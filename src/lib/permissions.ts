export const PERMISSION_KEYS = [
  "canViewData",
  "canFillReadings",
  "canApproveReadings",
  "canManageUnits",
  "canAssignUsers",
  "canManageRoles",
  "canExportData",
  "canViewFinance",
  "canManageFinance",
  "canManageTariffs",
] as const;

export type PermissionKey = (typeof PERMISSION_KEYS)[number];

export const PERMISSION_LABELS: Record<PermissionKey, string> = {
  canViewData: "Peržiūrėti objekto duomenis",
  canFillReadings: "Pildyti ir redaguoti rodmenis",
  canApproveReadings: "Tvirtinti mėnesio rodmenis",
  canManageUnits: "Valdyti patalpas ir butus",
  canAssignUsers: "Priskirti vartotojus objektams",
  canManageRoles: "Valdyti roles ir teises",
  canExportData: "Eksportuoti duomenis",
  canViewFinance: "Matyti finansus (sąskaitos, mokėjimai, skolos)",
  canManageFinance: "Išrašyti sąskaitas ir tvarkyti mokėjimus",
  canManageTariffs: "Keisti tarifus",
};

export type Permissions = Record<PermissionKey, boolean>;

export const SYSTEM_ADMIN_ROLE_NAME = "Administratorius";

/** Default roles created for every new organization, mirroring the approved mockup. */
export const DEFAULT_ROLES: Array<{ name: string; isSystem: boolean } & Permissions> = [
  {
    name: "Administratorius",
    isSystem: true,
    canViewData: true,
    canFillReadings: true,
    canApproveReadings: true,
    canManageUnits: true,
    canAssignUsers: true,
    canManageRoles: true,
    canExportData: true,
    canViewFinance: true,
    canManageFinance: true,
    canManageTariffs: true,
  },
  {
    name: "Pastato valdytojas",
    isSystem: false,
    canViewData: true,
    canFillReadings: true,
    canApproveReadings: true,
    canManageUnits: true,
    canAssignUsers: false,
    canManageRoles: false,
    canExportData: true,
    canViewFinance: false,
    canManageFinance: false,
    canManageTariffs: false,
  },
  {
    name: "Atsakingas asmuo",
    isSystem: false,
    canViewData: true,
    canFillReadings: true,
    canApproveReadings: false,
    canManageUnits: false,
    canAssignUsers: false,
    canManageRoles: false,
    canExportData: false,
    canViewFinance: false,
    canManageFinance: false,
    canManageTariffs: false,
  },
  {
    name: "Skaitytojas",
    isSystem: false,
    canViewData: true,
    canFillReadings: false,
    canApproveReadings: false,
    canManageUnits: false,
    canAssignUsers: false,
    canManageRoles: false,
    canExportData: true,
    canViewFinance: false,
    canManageFinance: false,
    canManageTariffs: false,
  },
];
