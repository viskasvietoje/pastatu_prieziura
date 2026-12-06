"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireUser, canAccessBuilding } from "@/lib/current-user";
import { logAction } from "@/lib/audit";

export type TariffActionResult = { error?: string; success?: string };

const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;

async function guard(buildingId: string) {
  const user = await requireUser();
  if (!user.permissions.canManageTariffs || !canAccessBuilding(user, buildingId)) return { user, building: null };
  const building = await prisma.building.findFirst({ where: { id: buildingId, organizationId: user.organizationId } });
  return { user, building };
}
const actor = (u: { id: string; name: string; organizationId: string }) => ({ id: u.id, name: u.name, organizationId: u.organizationId });

/** "0,0837" / "0.0837" / "" → micro-euros or null; NaN when not a number. */
function parseEur(v: FormDataEntryValue | null): number | null {
  const s = String(v ?? "").trim().replace(/\s/g, "").replace(",", ".");
  if (s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? Math.round(Number((n * 1_000_000).toPrecision(12))) : NaN;
}

const FIELDS = [
  ["heatingMicro", "Šildymas"],
  ["hotWaterMicro", "Karštas vanduo"],
  ["coldWaterMicro", "Šaltas vanduo"],
  ["meterFeeMicro", "Skaitiklio mokestis"],
  ["electricityMicro", "Elektra"],
  ["commonElectricityMicro", "Bendra elektra"],
  ["commonHeatingMicro", "Bendras šildymas"],
] as const;

export async function saveTariffMonthAction(
  buildingId: string,
  year: number,
  month: number,
  _prev: TariffActionResult,
  fd: FormData
): Promise<TariffActionResult> {
  const { user, building } = await guard(buildingId);
  if (!building) return { error: "Neturite teisės keisti tarifų." };
  const data: Record<string, number | null> = {};
  for (const [key, label] of FIELDS) {
    const v = parseEur(fd.get(key));
    if (Number.isNaN(v)) return { error: `${label}: neteisinga kaina.` };
    // Common tariffs (€/m²) are kept to 4 decimals like the others.
    data[key] = v !== null && (key === "commonElectricityMicro" || key === "commonHeatingMicro") ? Math.round(v / 100) * 100 : v;
  }
  // Electricity worked out from the supplier invoices is not in the form: keep it.
  if (!fd.has("electricityMicro")) delete data.electricityMicro;
  const before = await prisma.tariffMonth.findUnique({ where: { buildingId_year_month: { buildingId, year, month } } });
  await prisma.tariffMonth.upsert({
    where: { buildingId_year_month: { buildingId, year, month } },
    create: { buildingId, year, month, ...data },
    update: data,
  });
  const changes = FIELDS.filter(([k]) => k in data && (before?.[k] ?? null) !== data[k]).map(
    ([k, label]) => `${label}: ${before?.[k] == null ? "—" : before[k]! / 1e6} → ${data[k] == null ? "—" : data[k]! / 1e6}`
  );
  if (changes.length) {
    await logAction(actor(user), "tariff.update", `${building.name} ${ym(year, month)}: ${changes.join("; ")}`, {
      entityType: "building",
      entityId: buildingId,
    });
  }
  revalidatePath(`/app/objects/${buildingId}/tariffs`);
  return { success: "Išsaugota." };
}
