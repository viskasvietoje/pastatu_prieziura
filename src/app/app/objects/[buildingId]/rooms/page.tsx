import Link from "next/link";
import { requireUser } from "@/lib/current-user";
import { requireBuilding } from "@/lib/building-guard";
import { prisma } from "@/lib/prisma";
import { BuildingHeader } from "@/components/building-header";
import { NewUnitForm } from "./new-unit-form";
import { ImportUnitsForm } from "./import-units-form";
import { UnitsTable } from "./units-table";

export default async function RoomsPage({
  params,
}: {
  params: Promise<{ buildingId: string }>;
}) {
  const { buildingId } = await params;
  const user = await requireUser();
  const building = await requireBuilding(user, buildingId);

  const units = await prisma.unit.findMany({
    where: { buildingId },
    orderBy: [{ floor: "asc" }, { number: "asc" }],
  });

  return (
    <>
      <BuildingHeader
        eyebrow="Patalpos ir butai"
        name={building.name}
        logoDataUrl={building.logoDataUrl}
        subtitle={`${building.address}, ${building.city}`}
      />

      <div className="panel spaced">
        <div className="panel-title">
          <h3>Patalpų sąrašas</h3>
          <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
            <span className="muted">{units.length} patalpos</span>
            {user.permissions.canManageUnits && (
              <>
                <ImportUnitsForm buildingId={buildingId} />
                <NewUnitForm buildingId={buildingId} />
              </>
            )}
          </div>
        </div>

        {units.length === 0 ? (
          <div style={{ padding: 32, textAlign: "center", color: "#788597" }}>
            Šiame objekte dar nėra pridėtų patalpų.
          </div>
        ) : (
          <UnitsTable units={units} buildingId={buildingId} canManageUnits={user.permissions.canManageUnits} />
        )}

        <div className="foot">
          <span className="muted">Rodmenys pildomi kiekvienai patalpai atskirai</span>
          <Link href={`/app/objects/${buildingId}/readings`} className="btn primary">
            Pildyti rodmenis
          </Link>
        </div>
      </div>
    </>
  );
}
