import { requireUser } from "@/lib/current-user";
import { requireBuilding } from "@/lib/building-guard";
import { prisma } from "@/lib/prisma";
import { buildingWhere, currentYearMonth } from "@/lib/scope";
import { BuildingSwitcher } from "@/components/building-switcher";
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

  const [units, buildings] = await Promise.all([
    prisma.unit.findMany({
      where: { buildingId },
      include: { readings: { where: { year, month } } },
      orderBy: [{ floor: "asc" }, { number: "asc" }],
    }),
    prisma.building.findMany({
      where: buildingWhere(user),
      select: { id: true, name: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);

  const unitRows: UnitRow[] = units.map((u) => {
    const reading = u.readings[0];
    return {
      id: u.id,
      number: u.number,
      projectNumber: u.projectNumber,
      floor: u.floor,
      area: u.area,
      coldWater: toFieldString(reading?.coldWater),
      hotWater: toFieldString(reading?.hotWater),
      heating: toFieldString(reading?.heating),
      electricity: toFieldString(reading?.electricity),
    };
  });

  const completed = unitRows.filter((u) =>
    [u.coldWater, u.hotWater, u.heating, u.electricity].every((v) => v !== "")
  ).length;
  const pct = unitRows.length === 0 ? 0 : Math.round((completed / unitRows.length) * 100);

  return (
    <>
      <div
        style={{
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: 16,
          flexWrap: "wrap",
        }}
      >
        <BuildingHeader
          eyebrow="Skaitiklių rodmenys"
          name={building.name}
          logoDataUrl={building.logoDataUrl}
          subtitle={building.city}
        />
        {buildings.length > 1 && (
          <BuildingSwitcher buildings={buildings} currentId={buildingId} segment="readings" />
        )}
      </div>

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
