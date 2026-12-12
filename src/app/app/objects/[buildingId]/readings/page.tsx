import { notFound } from "next/navigation";
import { requireUser } from "@/lib/current-user";
import { requireBuilding } from "@/lib/building-guard";
import { prisma } from "@/lib/prisma";
import { isLockedMonth, previousYearMonth, reportingYearMonth } from "@/lib/scope";
import { CUMULATIVE_FIELDS, lastKnownValues } from "@/lib/last-known";
import { carryOverHeating } from "@/lib/close-month";
import { BuildingHeader } from "@/components/building-header";
import { ReadingsGrid, type UnitRow } from "./readings-grid";
import { CommonMeters, type CommonMeterRow } from "./common-meters";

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
  if (!user.permissions.canViewReadings) notFound();
  const building = await requireBuilding(user, buildingId);

  const defaults = reportingYearMonth();
  const year = Number(sp.year) || defaults.year;
  const month = Number(sp.month) || defaults.month;
  const statusFilter = sp.status ?? "all";
  const sectionFilter = sp.korpusas ?? "all";
  const locked = isLockedMonth(year, month);

  // Close out heating for the month that most recently locked, and for the
  // month being viewed if it is a locked one.
  const justClosed = previousYearMonth(defaults.year, defaults.month);
  await carryOverHeating(building, justClosed.year, justClosed.month);
  if (locked && (year !== justClosed.year || month !== justClosed.month)) {
    await carryOverHeating(building, year, month);
  }

  const units = await prisma.unit.findMany({
    where: { buildingId },
    include: { readings: { where: { year, month } }, meterOf: { select: { number: true, projectNumber: true } } },
    orderBy: [{ floor: "asc" }, { number: "asc" }],
  });
  // Shared meters (K-BEK, K-Picerija): how the invoice counts them.
  const labelOf = new Map(units.map((u) => [u.id, u.projectNumber ?? u.number]));
  const meterNote = (u: (typeof units)[number]) =>
    [
      u.waterShareOfUnitId ? `vanduo: ${u.waterSharePercent} % iš ${labelOf.get(u.waterShareOfUnitId) ?? "—"}` : null,
      units.some((x) => x.waterShareOfUnitId === u.id) ? `vanduo dalijamas su ${units.filter((x) => x.waterShareOfUnitId === u.id).map((x) => labelOf.get(x.id)).join(", ")}` : null,
      u.electricityMinusUnitId ? `elektra − ${labelOf.get(u.electricityMinusUnitId) ?? "—"}` : null,
    ]
      .filter(Boolean)
      .join("; ") || null;
  // Heat from the Miesto gijos invoice (UAB E47's flats have no heat meter): the month's kWh.
  const heatOf = new Map(
    (await prisma.heatAllocation.findMany({ where: { unitId: { in: units.map((u) => u.id) }, year, month } })).map((a) => [a.unitId, a.heatingKwh])
  );
  const known = await lastKnownValues(
    units.map((u) => u.id),
    year,
    month
  );

  const unitRows: UnitRow[] = units.map((u) => {
    const reading = u.readings[0];
    const last = known.get(u.id) ?? {};
    const lastFrom = known.from.get(u.id) ?? {};

    const row: UnitRow = {
      id: u.id,
      number: u.number,
      projectNumber: u.projectNumber,
      floor: u.floor,
      area: u.area,
      trackElectricity: u.trackElectricity,
      meterOfLabel: u.meterOf ? (u.meterOf.projectNumber ?? u.meterOf.number) : null,
      meterNote: meterNote(u),
      coldWater: toFieldString(reading?.coldWater),
      hotWater: toFieldString(reading?.hotWater),
      heating: toFieldString(reading?.heating),
      electricity: toFieldString(reading?.electricity),
      electricityTwoZone: u.electricityTwoZone,
      electricityNight: toFieldString(reading?.electricityNight),
      prefilled: {},
      previous: {},
      previousFrom: {},
      legacy: Boolean(reading?.electricityLegacy && reading.electricity !== null),
      heatInvoiceKwh: heatOf.get(u.id) ?? null,
    };
    // An empty cumulative meter means "unchanged": show the last known value in grey.
    for (const f of CUMULATIVE_FIELDS) {
      if ((f === "electricity" || f === "electricityNight") && !u.trackElectricity) continue;
      if (f === "electricityNight" && !u.electricityTwoZone) continue;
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

  const meters = await prisma.commonMeter.findMany({
    where: { buildingId },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    include: {
      readings: {
        where: { OR: [{ year: { lt: year } }, { year, month: { lte: month } }] },
        orderBy: [{ year: "desc" }, { month: "desc" }],
        take: 2,
      },
    },
  });
  const meterRows: CommonMeterRow[] = meters.map((m) => {
    const current = m.readings.find((r) => r.year === year && r.month === month);
    const prev = m.readings.find((r) => r !== current);
    return {
      id: m.id,
      name: m.name,
      value: current?.electricity ?? null,
      previous: prev ? { value: prev.electricity, label: `${prev.year}-${String(prev.month).padStart(2, "0")}` } : null,
    };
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
        isAdmin={user.permissions.canApproveReadings}
        years={years}
        reporting={defaults}
      />
      <CommonMeters
        key={`common-${year}-${month}`}
        buildingId={buildingId}
        year={year}
        month={month}
        meters={meterRows}
        canEdit={user.permissions.canFillReadings}
        locked={locked}
        isAdmin={user.permissions.canApproveReadings}
      />
    </>
  );
}
