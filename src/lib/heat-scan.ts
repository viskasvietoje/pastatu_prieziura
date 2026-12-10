import { prisma } from "@/lib/prisma";
import { uniqueKey, type HeatBlock } from "@/lib/heat-allocation";

export type HeatValues = Pick<HeatBlock, "heatingKwh" | "hotWaterHeatKwh" | "commonKwh" | "lossesKwh">;

export type HeatScanRow = HeatBlock & {
  /** The unit with this unique number (or null: choose one). */
  unitId: string | null;
  /** Already stored for that unit and month. */
  current: HeatValues | null;
};

export type HeatScan = {
  /** The building the invoice went to (maybe not the one it was uploaded in). */
  buildingId: string;
  year: number;
  month: number;
  rows: HeatScanRow[];
  /** Units to choose from for a block no unit has the number of. */
  units: Array<{ id: string; label: string; uniqueNumber: string | null }>;
};

/** The invoice's blocks matched to the building's units by their unique number. */
export async function heatScanOf(buildingId: string, year: number, month: number, blocks: HeatBlock[]): Promise<HeatScan> {
  const units = await prisma.unit.findMany({
    where: { buildingId, meterOfUnitId: null },
    select: { id: true, number: true, projectNumber: true, uniqueNumber: true },
  });
  const byKey = new Map(units.filter((u) => u.uniqueNumber).map((u) => [uniqueKey(u.uniqueNumber!), u.id]));
  const stored = new Map(
    (await prisma.heatAllocation.findMany({ where: { unitId: { in: units.map((u) => u.id) }, year, month } })).map((a) => [a.unitId, a]),
  );
  const natural = (a: string, b: string) => a.localeCompare(b, "lt", { numeric: true });
  return {
    buildingId,
    year,
    month,
    rows: blocks.map((b) => {
      const unitId = byKey.get(uniqueKey(b.uniqueNumber)) ?? null;
      const s = unitId ? stored.get(unitId) : undefined;
      return { ...b, unitId, current: s ? { heatingKwh: s.heatingKwh, hotWaterHeatKwh: s.hotWaterHeatKwh, commonKwh: s.commonKwh, lossesKwh: s.lossesKwh } : null };
    }),
    units: units
      .map((u) => ({ id: u.id, label: u.projectNumber ?? u.number, uniqueNumber: u.uniqueNumber }))
      .sort((a, b) => natural(a.label, b.label)),
  };
}

