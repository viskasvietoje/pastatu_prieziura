import { requireUser } from "@/lib/current-user";
import { requireBuilding } from "@/lib/building-guard";
import { prisma } from "@/lib/prisma";
import { isLockedMonth, previousYearMonth, reportingYearMonth } from "@/lib/scope";
import { CUMULATIVE_FIELDS, lastKnownValues } from "@/lib/last-known";
import { carryOverHeating } from "@/lib/close-month";
import { BuildingHeader } from "@/components/building-header";
import { ReadingsGrid, type UnitRow } from "./readings-grid";

function toFieldString(v: number | null | undefined) {
  return v === null || v === undefined ? "" : String(v);
}


export default async function ReadingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ buildingId: string }>;
  searchParams: Promise<{ year?: string; month?: string; status?: string; korpusas?: string }>;
}) {
  const { buildingId } = await params;
  const sp = await searchParams;
  const user = await requireUser();
  const building = await requireBuilding(user, buildingId);

  const defaults = reportingYearMonth();
  const year = Number(sp.year) || defaults.year;
  const month = Number(sp.month) || defaults.month;
  const statusFilter = sp.status ?? "all";
  const sectionFilter = sp.korpusas ?? "all";
  const locked = isLockedMonth(year, month);
  const prev = previousYearMonth(year, month);

  // Close out heating for the month that most recently locked, and for the
  // month being viewed if it is a locked one.
  const justClosed = previousYearMonth(defaults.year, defaults.month);
  await carryOverHeating(building, justClosed.year, justClosed.month);
  if (locked && (year !== justClosed.year || month !== justClosed.month)) {
    await carryOverHeating(building, year, month);
  }

  const units = await prisma.unit.findMany({
    where: { buildingId },
    include: {
      readings: {
        where: { OR: [{ year, month }, { year: prev.year, month: prev.month }] },
      },
    },
    orderBy: [{ floor: "asc" }, { number: "asc" }],
  });
  const known = await lastKnownValues(
    units.map((u) => u.id),
    year,
    month
  );

  const unitRows: UnitRow[] = units.map((u) => {
    const reading = u.readings.find((r) => r.year === year && r.month === month);
    const prevReading = u.readings.find((r) => r.year === prev.year && r.month === prev.month);
    const last = known.get(u.id) ?? {};
    const lastFrom = known.from.get(u.id) ?? {};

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
      previousFrom: {},
      previousElectricity: prevReading?.electricity ?? null,
    };
    // An empty cumulative meter means "unchanged": show the last known value in grey.
    for (const f of CUMULATIVE_FIELDS) {
      const v = last[f];
      if (v === undefined) continue;
      row.previous[f] = v;
      const src = lastFrom[f];
      if (src) row.previousFrom[f] = src;
      if (row[f] === "") {
        row[f] = String(v);
        row.prefilled[f] = true;
      }
    }
    return row;
  });

  // Every year from the oldest data on, through 2100.
  const oldest = await prisma.meterReading.aggregate({
    where: { unit: { buildingId } },
    _min: { year: true },
  });
  const firstYear = Math.min(oldest._min.year ?? defaults.year, year, defaults.year - 1);
  const lastYear = 2100;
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
        sectionFilter={sectionFilter}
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
