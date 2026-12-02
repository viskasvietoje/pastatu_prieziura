import { requireUser } from "@/lib/current-user";
import { prisma } from "@/lib/prisma";
import { buildingWhere } from "@/lib/scope";
import { ObjectsIcon } from "@/components/icons";
import { NewBuildingForm } from "./new-building-form";

export default async function ObjectsPage() {
  const user = await requireUser();

  const buildings = await prisma.building.findMany({
    where: buildingWhere(user),
    include: { _count: { select: { units: true } } },
    orderBy: { createdAt: "asc" },
  });

  return (
    <>
      <h1>Objektai</h1>
      <div className="muted">Visi administruojami pastatai vienoje vietoje</div>

      <div className="panel spaced">
        <div className="panel-title">
          <h3>Objektų sąrašas</h3>
          <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
            <span className="muted">{buildings.length} objektai</span>
            {user.permissions.canManageUnits && <NewBuildingForm />}
          </div>
        </div>

        {buildings.length === 0 && (
          <div style={{ padding: 32, textAlign: "center", color: "#788597" }}>
            Dar nėra pridėtų objektų.
          </div>
        )}

        {buildings.map((b) => (
          <div className="obj" key={b.id}>
            <div className="objicon">
              <ObjectsIcon />
            </div>
            <div className="grow">
              <strong>{b.name}</strong>
              <div className="muted">
                {b.address}, {b.city} · {b._count.units} patalpos
              </div>
            </div>
            <a className="btn" href={`/app/objects/${b.id}/rooms`}>
              Atidaryti
            </a>
          </div>
        ))}
      </div>
    </>
  );
}
