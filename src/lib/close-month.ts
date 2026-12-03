import { prisma } from "@/lib/prisma";
import { lastKnownValues } from "@/lib/last-known";
import { isLockedMonth } from "@/lib/scope";
import { logAction } from "@/lib/audit";
import { MONTHS_LT } from "@/lib/readings";

/**
 * Once a month is closed, an empty heating reading stops being a grey
 * suggestion: the last known value is written in as that month's reading.
 * There is no scheduler, so this runs (idempotently) when the readings page
 * is opened; only units still missing heating for that month are touched.
 */
export async function carryOverHeating(
  building: { id: string; name: string; organizationId: string },
  year: number,
  month: number
): Promise<number> {
  if (!isLockedMonth(year, month)) return 0;

  const units = await prisma.unit.findMany({
    where: { buildingId: building.id },
    select: { id: true, readings: { where: { year, month }, select: { heating: true } } },
  });
  const missing = units.filter((u) => u.readings[0]?.heating == null).map((u) => u.id);
  if (missing.length === 0) return 0;

  const known = await lastKnownValues(missing, year, month);
  let carried = 0;
  for (const unitId of missing) {
    const heating = known.get(unitId)?.heating;
    if (heating === undefined) continue;
    try {
      await prisma.meterReading.upsert({
        where: { unitId_year_month: { unitId, year, month } },
        create: { unitId, year, month, heating, status: "DRAFT" },
        update: { heating },
      });
      carried++;
    } catch (err) {
      // A parallel page load may have just created the same row.
      console.error("[close-month] heating carry-over failed", unitId, err);
    }
  }

  if (carried > 0) {
    await logAction(
      { id: null, name: "Sistema", organizationId: building.organizationId },
      "reading.close",
      `Uždarytas ${MONTHS_LT[month - 1].toLowerCase()} ${year} („${building.name}"): neįvestas šildymas perkeltas iš paskutinio rodmens ${carried} patalpoms`,
      { entityType: "building", entityId: building.id, details: { period: `${year}-${String(month).padStart(2, "0")}`, carried } }
    );
  }
  return carried;
}
