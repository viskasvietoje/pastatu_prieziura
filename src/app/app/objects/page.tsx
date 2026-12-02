import { requireUser } from "@/lib/current-user";
import { prisma } from "@/lib/prisma";
import { buildingWhere } from "@/lib/scope";
import { ObjectsIcon } from "@/components/icons";
import { NewBuildingForm } from "./new-building-form";
import { DeleteBuildingButton } from "./delete-building-button";
import { EditBuildingForm } from "./edit-building-form";

export default async function ObjectsPage() {
  const user = await requireUser();

  const buildings = (
    await prisma.building.findMany({
      where: buildingWhere(user),
      include: { _count: { select: { units: true } } },
    })
  ).sort((a, b) => a.name.localeCompare(b.name, "lt"));

  return (
    <>
      <h1>Objektai</h1>
      <div className="muted">Visi administruojami pastatai vienoje vietoje</div>

      <div className="panel spaced">
        <div className="panel-title">
          <h3>Objektų sąrašas</h3>
          <span className="muted">{buildings.length} objektai</span>
        </div>

        <div style={{ padding: 20 }}>
          <div className="object-grid">
            {buildings.map((b) => (
              <div className="object-card" key={b.id}>
                <a
                  className="object-card-link"
                  href={`/app/objects/${b.id}/rooms`}
                  aria-label={`Atidaryti ${b.name}`}
                />
                {user.permissions.canManageUnits && (
                  <>
                    <EditBuildingForm building={b} />
                    <DeleteBuildingButton buildingId={b.id} name={b.name} />
                  </>
                )}
                {b.logoDataUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={b.logoDataUrl} alt="" className="object-card-logo" />
                ) : (
                  <div className="object-card-icon">
                    <ObjectsIcon />
                  </div>
                )}
                <div className="object-card-name">{b.name}</div>
                <div className="object-card-meta">
                  {b.city} · {b._count.units} patalpos
                </div>
              </div>
            ))}

            {user.permissions.canManageUnits && <NewBuildingForm />}
          </div>

          {buildings.length === 0 && !user.permissions.canManageUnits && (
            <div style={{ padding: 32, textAlign: "center", color: "#788597" }}>
              Dar nėra pridėtų objektų.
            </div>
          )}
        </div>
      </div>
    </>
  );
}
