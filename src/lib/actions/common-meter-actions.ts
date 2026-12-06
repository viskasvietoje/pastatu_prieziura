"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireUser, canAccessBuilding } from "@/lib/current-user";
import { isLockedMonth } from "@/lib/scope";
import { logAction } from "@/lib/audit";

export type CommonMeterResult = { error?: string; saved?: number };

/** Saves stairwell / parking electricity meter readings (kWh, as on the meter) for one month. */
export async function saveCommonMeterReadingsAction(
  buildingId: string,
  year: number,
  month: number,
  unlockLocked: boolean,
  values: Array<{ meterId: string; value: string }>
): Promise<CommonMeterResult> {
  const user = await requireUser();
  if (!user.permissions.canFillReadings || !canAccessBuilding(user, buildingId)) {
    return { error: "Neturite teisės pildyti šio objekto rodmenų." };
  }
  if (isLockedMonth(year, month) && !(user.permissions.canApproveReadings && unlockLocked)) {
    return { error: "Šis mėnuo užrakintas: rodmenų keisti nebegalima." };
  }
  const meters = await prisma.commonMeter.findMany({
    where: { buildingId, building: { organizationId: user.organizationId } },
    include: { readings: { where: { year, month } } },
  });
  const byId = new Map(meters.map((m) => [m.id, m]));
  const changes: string[] = [];
  for (const v of values) {
    const meter = byId.get(v.meterId);
    if (!meter) return { error: "Skaitliukas nerastas." };
    const text = v.value.trim().replace(/\s/g, "").replace(",", ".");
    const before = meter.readings[0]?.electricity ?? null;
    if (text === "") {
      if (before !== null) {
        await prisma.commonMeterReading.deleteMany({ where: { meterId: meter.id, year, month } });
        changes.push(`${meter.name}: ${before} → —`);
      }
      continue;
    }
    const n = Number(text);
    if (!Number.isFinite(n) || n < 0) return { error: `${meter.name}: neteisingas parodymas.` };
    if (n === before) continue;
    await prisma.commonMeterReading.upsert({
      where: { meterId_year_month: { meterId: meter.id, year, month } },
      create: { meterId: meter.id, year, month, electricity: n },
      update: { electricity: n },
    });
    changes.push(`${meter.name}: ${before ?? "—"} → ${n}`);
  }
  if (changes.length) {
    await logAction(
      { id: user.id, name: user.name, organizationId: user.organizationId },
      "reading.save",
      `Bendri skaitliukai ${year}-${String(month).padStart(2, "0")}: ${changes.join("; ")}`,
      { entityType: "building", entityId: buildingId }
    );
  }
  revalidatePath(`/app/objects/${buildingId}/readings`);
  return { saved: changes.length };
}
