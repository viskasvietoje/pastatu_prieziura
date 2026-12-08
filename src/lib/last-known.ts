import { prisma } from "@/lib/prisma";

export const CUMULATIVE_FIELDS = ["coldWater", "hotWater", "heating", "electricity", "electricityNight"] as const;
export type CumulativeField = (typeof CUMULATIVE_FIELDS)[number];
export type LastKnown = Partial<Record<CumulativeField, number>>;
/** Which month each last known value was read in. */
export type LastKnownFrom = Partial<Record<CumulativeField, { year: number; month: number }>>;

/** How far back to look for a meter's last reading. */
const LOOKBACK_MONTHS = 36;

/**
 * For each unit, the most recent reading of every cumulative meter before the
 * given month. A month left empty means "unchanged", so this skips over gaps
 * (no heating all summer) back to the last month that has a value.
 */
export async function lastKnownValues(unitIds: string[], year: number, month: number) {
  const result = new Map<string, LastKnown>();
  const from = new Map<string, LastKnownFrom>();
  if (unitIds.length === 0) return Object.assign(result, { from });

  const fromKey = year * 12 + (month - 1) - LOOKBACK_MONTHS;
  const fromYear = Math.floor(fromKey / 12);
  const readings = await prisma.meterReading.findMany({
    where: {
      unitId: { in: unitIds },
      year: { gte: fromYear, lte: year },
      NOT: { year, month: { gte: month } },
    },
    select: {
      unitId: true,
      year: true,
      month: true,
      coldWater: true,
      hotWater: true,
      heating: true,
      electricity: true,
      electricityLegacy: true,
      electricityNight: true,
    },
    orderBy: [{ year: "desc" }, { month: "desc" }],
  });

  for (const r of readings) {
    if (r.year * 12 + (r.month - 1) < fromKey) continue;
    const known = result.get(r.unitId) ?? {};
    const src = from.get(r.unitId) ?? {};
    for (const f of CUMULATIVE_FIELDS) {
      // Old electricity values are a month's consumption, not a meter reading.
      const v = f === "electricity" && r.electricityLegacy ? null : r[f];
      if (known[f] === undefined && v !== null) {
        known[f] = v;
        src[f] = { year: r.year, month: r.month };
      }
    }
    result.set(r.unitId, known);
    from.set(r.unitId, src);
  }
  return Object.assign(result, { from });
}
