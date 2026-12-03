import { requireUser } from "@/lib/current-user";
import { requireBuilding } from "@/lib/building-guard";
import { prisma } from "@/lib/prisma";
import { isLockedMonth, previousYearMonth, reportingYearMonth } from "@/lib/scope";
import { BuildingHeader } from "@/components/building-header";
import { ReadingsGrid, type UnitRow } from "./readings-grid";

function toFieldString(v: number | null | undefined) {
  return v === null || v === undefined ? "" : String(v);
}

/** Cumulative meters: an open month starts from last month's reading. */
const PREFILL_FIELDS = ["coldWater", "hotWater", "heating"] as const;

export default async function ReadingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ buildingId: string }>;
  searchParams: Promise<{ year?: string; month?: string; status?: string }>;
}) {
  const { buildingId } = await params;
  const sp = await searchParams;
  const user = await requireUser();
  const building = await requireBuilding(user, buildingId);

  const defaults = reportingYearMonth();
  const year = Number(sp.year) || defaults.year;
  const month = Number(sp.month) || defaults.month;
  const statusFilter = sp.status ?? "all";
  const locked = isLockedMonth(year, month);
  const prev = previousYearMonth(year, month);

  const units = await prisma.unit.findMany({
    where: { buildingId },
    include: {
      readings: { where: { OR: [{ year, month }, { year: prev.year, month: prev.month }] } },
    },
    orderBy: [{ floor: "asc" }, { number: "asc" }],
  });

  const unitRows: UnitRow[] = units.map((u) => {
    const reading = u.readings.find((r) => r.year === year && r.month === month);
    const prevReading = u.readings.find((r) => r.year === prev.year && r.month === prev.month);

    const row: UnitRow = {
      id: u.id,
      number: u.number,
      projectNumber: u.projectNumber,
      floor: u.floor,
      area: u.area,
      trackElectricity: u.trackElectricity,
      coldWater: toFieldString(reading?.coldWater),
      hotWater: toFieldString(reading?.hotWater),
      heating: toFieldString(reading?.heating),
      electricity: toFieldString(reading?.electricity),
      prefilled: {},
      previous: {},
    };
    for (const f of PREFILL_FIELDS) {
      const v = prevReading?.[f];
      if (v !== null && v !== undefined) row.previous[f] = v;
    }

    if (!locked && prevReading) {
      for (const f of PREFILL_FIELDS) {
        if (row[f] === "" && prevReading[f] !== null) {
          row[f] = String(prevReading[f]);
          row.prefilled[f] = true;
        }
      }
    }
    return row;
  });

  // Every year that has data, through next year, so the wheel always reaches today.
  const oldest = await prisma.meterReading.aggregate({
    where: { unit: { buildingId } },
    _min: { year: true },
  });
  const firstYear = Math.min(oldest._min.year ?? defaults.year, year, defaults.year - 1);
  const lastYear = Math.max(defaults.year + 1, year);
  const years = Array.from({ length: lastYear - firstYear + 1 }, (_, i) => firstYear + i);

  return (
    <>
      <BuildingHeader
        name={building.name}
        logoDataUrl={building.logoDataUrl}
        subtitle={`${building.address}, ${building.city}`}
      />

      <ReadingsGrid
        key={`${year}-${month}`}
        buildingId={buildingId}
        year={year}
        month={month}
        statusFilter={statusFilter}
        initialUnits={unitRows}
        canFill={user.permissions.canFillReadings}
        locked={locked}
        isAdmin={user.isSystemRole}
        years={years}
        reporting={defaults}
      />
    </>
  );
}
