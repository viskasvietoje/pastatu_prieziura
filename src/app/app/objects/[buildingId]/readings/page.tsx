import { requireUser } from "@/lib/current-user";
import { requireBuilding } from "@/lib/building-guard";
import { prisma } from "@/lib/prisma";
import { currentYearMonth } from "@/lib/scope";
import { BuildingHeader } from "@/components/building-header";
import { readingState } from "@/lib/readings";
import { ReadingsGrid, type UnitRow } from "./readings-grid";

function toFieldString(v: number | null | undefined) {
  return v === null || v === undefined ? "" : String(v);
}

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

  const defaults = currentYearMonth();
  const year = Number(sp.year) || defaults.year;
  const month = Number(sp.month) || defaults.month;
  const statusFilter = sp.status ?? "all";

  const units = await prisma.unit.findMany({
    where: { buildingId },
    include: { readings: { where: { year, month } } },
    orderBy: [{ floor: "asc" }, { number: "asc" }],
  });

  const unitRows: UnitRow[] = units.map((u) => {
    const reading = u.readings[0];
    return {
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
    };
  });

  const completed = unitRows.filter((u) => readingState(u, u.trackElectricity) === "ok").length;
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
          <div className="muted">Visi 4 rodmenys</div>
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
        canEdit={user.permissions.canFillReadings}
      />
    </>
  );
}
