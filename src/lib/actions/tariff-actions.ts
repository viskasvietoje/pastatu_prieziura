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
    // Only the columns of the company shown are in the form; the others stay as they are.
    if (!fd.has(key)) continue;
    const v = parseEur(fd.get(key));
    if (Number.isNaN(v)) return { error: `${label}: neteisinga kaina.` };
    // Common tariffs (€/m²) are kept to 4 decimals like the others.
    data[key] = v !== null && (key === "commonElectricityMicro" || key === "commonHeatingMicro") ? Math.round(v / 100) * 100 : v;
  }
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

/** A company's fixed price of an invoice line (e.g. „Administravimo paslaugos“ €/m²); empty — from the month's tariffs. */
export async function saveServicePriceAction(
  buildingId: string,
  serviceId: string,
  _prev: TariffActionResult,
  fd: FormData
): Promise<TariffActionResult> {
  const { user, building } = await guard(buildingId);
  if (!building) return { error: "Neturite teisės keisti tarifų." };
  const cs = await prisma.companyService.findFirst({
    where: { id: serviceId, company: { organizationId: user.organizationId } },
    include: { company: { select: { name: true } } },
  });
  if (!cs) return { error: "Paslauga nerasta." };
  const v = parseEur(fd.get("price"));
  if (Number.isNaN(v) || v === null) return { error: "Įveskite kainą." };
  const name = String(fd.get("name") ?? "").trim() || cs.name;
  await prisma.companyService.update({ where: { id: cs.id }, data: { priceMicro: v, name } });
  const changes = [
    cs.priceMicro !== v ? `kaina ${cs.priceMicro === null ? "—" : cs.priceMicro / 1e6} → ${v / 1e6} €/${cs.unitLabel}` : null,
    cs.name !== name ? `pavadinimas „${cs.name}“ → „${name}“` : null,
  ].filter(Boolean);
  if (changes.length) {
    await logAction(actor(user), "tariff.update", `${cs.company.name}: „${cs.name}“ — ${changes.join("; ")}`, {
      entityType: "building",
      entityId: buildingId,
    });
  }
  revalidatePath(`/app/objects/${buildingId}/tariffs`);
  return { success: "Išsaugota." };
}
