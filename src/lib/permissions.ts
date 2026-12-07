/**
 * What a role may do. Every flag is a Role column; the built-in administrator
 * role always has all of them. Grouped by the area of the app they open.
 */
export const PERMISSION_GROUPS = [
  {
    title: "Objektai ir patalpos",
    items: [
      { key: "canViewData", label: "Matyti patalpas / butus", hint: "Meniu „Patalpos / butai“, butų sąrašas ir savininkai" },
      { key: "canManageBuildings", label: "Kurti, redaguoti ir trinti objektus", hint: "Objekto pavadinimas, adresas, plotas, logotipas" },
      { key: "canManageUnits", label: "Kurti ir redaguoti patalpas / butus", hint: "Butai, savininkai ir nuomininkai, „Rašoma sąskaita“, importas iš failo" },
    ],
  },
  {
    title: "Rodmenys",
    items: [
      { key: "canViewReadings", label: "Matyti rodmenis", hint: "Meniu „Rodmenys“: butų ir bendrųjų skaitiklių rodmenys" },
      { key: "canFillReadings", label: "Pildyti ir redaguoti rodmenis", hint: "Einamojo mėnesio butų ir bendrųjų skaitiklių rodmenys" },
      { key: "canApproveReadings", label: "Taisyti užrakintus mėnesius", hint: "Praėjusių mėnesių rodmenys; leidžiama įvesti mažesnį nei praėjusio mėnesio rodmenį" },
    ],
  },
  {
    title: "Finansai",
    items: [
      { key: "canViewFinance", label: "Matyti finansus", hint: "Sąskaitos, mokėjimai, skolos, sąskaitų PDF" },
      { key: "canManageFinance", label: "Tvarkyti mokėjimus ir sąskaitas", hint: "Mokėjimų priskyrimas butams, sąskaitų išrašymas ir siuntimas" },
      { key: "canImportBank", label: "Kelti banko išrašus", hint: "Meniu „Banko išrašai“: išrašų įkėlimas, archyvas, mokėjimų priskyrimas" },
      { key: "canAddPayments", label: "Įvesti mokėjimus ranka", hint: "Grynais ar į kitą sąskaitą sumokėti mokėjimai; jų trynimas" },
    ],
  },
  {
    title: "Tarifai",
    items: [
      { key: "canViewTariffs", label: "Matyti tarifus", hint: "Meniu „Tarifai“" },
      { key: "canManageTariffs", label: "Keisti tarifus", hint: "Mėnesio tarifų įrašymas ir taisymas" },
    ],
  },
  {
    title: "Tiekėjai",
    items: [
      { key: "canViewSuppliers", label: "Matyti tiekėjų sąskaitas", hint: "Meniu „Tiekėjai“: sąskaitos, grafikai, PDF" },
      { key: "canManageSuppliers", label: "Įkelti ir taisyti tiekėjų sąskaitas", hint: "PDF įkėlimas, sumų taisymas, trynimas" },
      { key: "canImportEso", label: "Importuoti ESO sąskaitas", hint: "Administratoriaus panelė → ESO sąskaitos: elektros padalijimas butams" },
    ],
  },
  {
    title: "Administravimas",
    items: [
      { key: "canAssignUsers", label: "Valdyti vartotojus", hint: "Kviesti vartotojus, keisti jų rolę ir objektus" },
      { key: "canManageRoles", label: "Valdyti roles ir teises", hint: "Kurti, keisti ir trinti roles" },
      { key: "canViewAuditLog", label: "Matyti veiksmų žurnalą", hint: "Administratoriaus panelė → Veiksmų žurnalas" },
    ],
  },
] as const;

export type PermissionKey = (typeof PERMISSION_GROUPS)[number]["items"][number]["key"];

export const PERMISSION_KEYS: PermissionKey[] = PERMISSION_GROUPS.flatMap((g) => g.items.map((i) => i.key));

export const PERMISSION_LABELS = Object.fromEntries(
  PERMISSION_GROUPS.flatMap((g) => g.items.map((i) => [i.key, i.label]))
) as Record<PermissionKey, string>;

/**
 * A permission that needs another one to make sense: editing needs seeing.
 * Turning the first on turns the second on; turning the second off turns the first off.
 */
export const PERMISSION_REQUIRES: Partial<Record<PermissionKey, PermissionKey[]>> = {
  canManageUnits: ["canViewData"],
  canFillReadings: ["canViewReadings"],
  canApproveReadings: ["canFillReadings", "canViewReadings"],
  canManageFinance: ["canViewFinance"],
  canImportBank: ["canViewFinance"],
  canAddPayments: ["canViewFinance"],
  canManageTariffs: ["canViewTariffs"],
  canManageSuppliers: ["canViewSuppliers"],
};

/** The flags after setting `key` to `value`, with what it needs (or what needs it) following along. */
export function withPermission(perms: Permissions, key: PermissionKey, value: boolean): Permissions {
  const next = { ...perms, [key]: value };
  if (value) {
    for (const k of PERMISSION_REQUIRES[key] ?? []) next[k] = true;
  } else {
    // Everything that needs `key`, also through another one.
    let changed = true;
    while (changed) {
      changed = false;
      for (const [k, needs] of Object.entries(PERMISSION_REQUIRES) as [PermissionKey, PermissionKey[]][]) {
        if (next[k] && needs.some((n) => !next[n])) {
          next[k] = false;
          changed = true;
        }
      }
    }
  }
  return next;
}

export type Permissions = Record<PermissionKey, boolean>;

/** Where an object opens: the first of its sections the user may see. */
export function firstBuildingSection(p: Permissions): string | null {
  if (p.canViewData) return "rooms";
  if (p.canViewReadings) return "readings";
  if (p.canViewFinance) return "finance";
  if (p.canViewTariffs) return "tariffs";
  if (p.canViewSuppliers) return "suppliers";
  return null;
}

export const SYSTEM_ADMIN_ROLE_NAME = "Administratorius";

const none = Object.fromEntries(PERMISSION_KEYS.map((k) => [k, false])) as Permissions;
const all = Object.fromEntries(PERMISSION_KEYS.map((k) => [k, true])) as Permissions;

/** Default roles created for every new organization. */
export const DEFAULT_ROLES: Array<{ name: string; isSystem: boolean } & Permissions> = [
  { name: SYSTEM_ADMIN_ROLE_NAME, isSystem: true, ...all },
  {
    name: "Pastato valdytojas",
    isSystem: false,
    ...none,
    canViewData: true,
    canManageBuildings: true,
    canManageUnits: true,
    canViewReadings: true,
    canFillReadings: true,
    canApproveReadings: true,
  },
  { name: "Atsakingas asmuo", isSystem: false, ...none, canViewData: true, canViewReadings: true, canFillReadings: true },
  { name: "Skaitytojas", isSystem: false, ...none, canViewData: true, canViewReadings: true },
];
