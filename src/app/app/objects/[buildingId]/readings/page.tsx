import { requireUser } from "@/lib/current-user";
import { requireBuilding } from "@/lib/building-guard";
import { prisma } from "@/lib/prisma";
import { isLockedMonth, previousYearMonth, reportingYearMonth } from "@/lib/scope";
import { BuildingHeader } from "@/components/building-header";
import { readingState } from "@/lib/readings";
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

  let completed = 0;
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
    if (readingState(row, u.trackElectricity) === "ok") completed++;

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

  const pct = unitRows.length === 0 ? 0 : Math.round((completed / unitRows.length) * 100);

  return (
    <>
      <BuildingHeader
        name={building.name}
        logoDataUrl={building.logoDataUrl}
        subtitle={`${building.address}, ${building.city}`}
      />

      <div className="metrics">
        <div className="metric">
          <div className="label">Patalpų iš viso</div>
          <strong>{unitRows.length}</strong>
          <div className="muted">Pasirinktas objektas</div>
        </div>
        <div className="metric">
          <div className="label">Užpildyta</div>
          <strong style={{ color: "#248256" }}>
            {completed} / {unitRows.length}
          </strong>
          <div className="muted">Visi privalomi rodmenys</div>
        </div>
        <div className="metric">
          <div className="label">Užpildymo progresas</div>
          <strong>{pct}%</strong>
          <div className="progress">
            <div style={{ width: `${pct}%` }} />
          </div>
        </div>
      </div>

      <ReadingsGrid
        key={`${year}-${month}`}
        buildingId={buildingId}
        year={year}
        month={month}
        statusFilter={statusFilter}
        initialUnits={unitRows}
        canEdit={user.permissions.canFillReadings && (!locked || user.isSystemRole)}
        locked={locked}
        isAdmin={user.isSystemRole}
      />
    </>
  );
}
