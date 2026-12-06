import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export type Actor = { id: string | null; name: string; organizationId: string };

export const ACTION_CATEGORIES: Record<string, string> = {
  auth: "Prisijungimai",
  building: "Objektai",
  unit: "Patalpos",
  reading: "Rodmenys",
  user: "Vartotojai",
  role: "Rolės ir teisės",
  import: "Importai",
  payment: "Finansai",
  tariff: "Tarifai",
  supplier: "Tiekėjai",
};

export const ACTION_LABELS: Record<string, string> = {
  "auth.login": "Prisijungimas",
  "auth.login_failed": "Nesėkmingas prisijungimas",
  "auth.logout": "Atsijungimas",
  "auth.register": "Registracija",
  "building.create": "Objektas sukurtas",
  "building.update": "Objektas redaguotas",
  "building.delete": "Objektas ištrintas",
  "unit.create": "Patalpa sukurta",
  "unit.update": "Patalpa redaguota",
  "unit.import": "Patalpų importas",
  "reading.save": "Rodmenys",
  "reading.close": "Mėnesio uždarymas",
  "reading.eso": "ESO rodmuo",
  "user.create": "Vartotojas pakviestas",
  "user.update": "Vartotojo teisės",
  "role.create": "Rolė sukurta",
  "role.update": "Rolė pakeista",
  "role.delete": "Rolė ištrinta",
  "import.sheets": "Rodmenų importas",
  "import.billing": "Finansų importas",
  "unit.occupant": "Savininko / nuomininko keitimas",
  "payment.assign": "Mokėjimo priskyrimas",
  "payment.manual": "Mokėjimas įvestas ranka",
  "payment.delete": "Mokėjimas ištrintas",
  "payment.invoice_number": "Sąskaitos numeris",
  "payment.bank_import": "Banko išrašo įkėlimas",
  "payment.assign_unit": "Mokėjimas priskirtas butui",
  "payment.ignore": "Mokėjimas atmestas („ne mūsų“)",
  "invoice.issue": "Sąskaita išrašyta",
  "invoice.send": "Sąskaita išsiųsta",
  "invoice.bulk": "Masinis sąskaitų siuntimas",
  "tariff.update": "Tarifai",
  "supplier.invoice": "Tiekėjo sąskaita",
};

/**
 * Records an action. A failure to log is reported but never undoes or fails
 * the action itself, which has already happened by the time this runs.
 */
export async function logAction(
  actor: Actor,
  action: string,
  summary: string,
  opts: { entityType?: string; entityId?: string; details?: Prisma.InputJsonValue } = {}
) {
  try {
    await prisma.auditLog.create({
      data: {
        organizationId: actor.organizationId,
        userId: actor.id,
        actorName: actor.name,
        action,
        summary,
        entityType: opts.entityType,
        entityId: opts.entityId,
        details: opts.details,
      },
    });
  } catch (err) {
    console.error("[audit] failed to record", action, err);
  }
}

type Change = { label: string; from: unknown; to: unknown };

const show = (v: unknown) => (v === null || v === undefined || v === "" ? "—" : String(v));

/** "Plotas: 44.6 → 45; Savininkas: — → UAB X", only for values that differ. */
export function describeChanges(changes: Change[]): string {
  return changes
    .filter((c) => show(c.from) !== show(c.to))
    .map((c) => `${c.label}: ${show(c.from)} → ${show(c.to)}`)
    .join("; ");
}
