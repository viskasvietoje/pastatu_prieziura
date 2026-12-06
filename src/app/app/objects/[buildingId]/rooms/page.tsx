import { notFound } from "next/navigation";
import Link from "next/link";
import { requireUser } from "@/lib/current-user";
import { requireBuilding } from "@/lib/building-guard";
import { prisma } from "@/lib/prisma";
import { syncCurrentOccupants } from "@/lib/occupants";
import { BuildingHeader } from "@/components/building-header";
import { NewUnitForm } from "./new-unit-form";
import { UnitsTable } from "./units-table";

export default async function RoomsPage({
  params,
}: {
  params: Promise<{ buildingId: string }>;
}) {
  const { buildingId } = await params;
  const user = await requireUser();
  if (!user.permissions.canViewData) notFound();
  const building = await requireBuilding(user, buildingId);

  await syncCurrentOccupants({ buildingId });
  const units = await prisma.unit.findMany({
    where: { buildingId },
    include: {
      occupants: {
        select: { id: true, fromYear: true, fromMonth: true, occupancyStatus: true, name: true, invoiceEmail: true },
      },
    },
    orderBy: [{ floor: "asc" }, { number: "asc" }],
  });

  return (
    <>
      <BuildingHeader
        name={building.name}
        logoDataUrl={building.logoDataUrl}
        subtitle={`${building.address}, ${building.city}`}
        actions={
          <>
            <span className="muted">{units.length} patalpos</span>
            {user.permissions.canManageUnits && <NewUnitForm buildingId={buildingId} />}
          </>
        }
      />

      <div className="spaced">
        {units.length === 0 ? (
          <div className="panel" style={{ padding: 32, textAlign: "center", color: "#788597" }}>
            Šiame objekte dar nėra pridėtų patalpų.
          </div>
        ) : (
          <UnitsTable units={units} buildingId={buildingId} canManageUnits={user.permissions.canManageUnits} />
        )}

        <div className="foot" style={{ borderTop: 0, paddingInline: 0 }}>
          <span className="muted">Rodmenys pildomi kiekvienai patalpai atskirai</span>
          <Link href={`/app/objects/${buildingId}/readings`} className="btn primary">
            Pildyti rodmenis
          </Link>
        </div>
      </div>
    </>
  );
}
