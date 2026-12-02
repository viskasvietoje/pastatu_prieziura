import Link from "next/link";
import { requireUser } from "@/lib/current-user";
import { requireBuilding } from "@/lib/building-guard";
import { prisma } from "@/lib/prisma";
import { BuildingHeader } from "@/components/building-header";
import { NewUnitForm } from "./new-unit-form";
import { ImportUnitsForm } from "./import-units-form";

export default async function RoomsPage({
  params,
}: {
  params: Promise<{ buildingId: string }>;
}) {
  const { buildingId } = await params;
  const user = await requireUser();
  const building = await requireBuilding(user, buildingId);

  const [units, people] = await Promise.all([
    prisma.unit.findMany({
      where: { buildingId },
      include: { responsiblePerson: { select: { id: true, name: true } } },
      orderBy: [{ floor: "asc" }, { number: "asc" }],
    }),
    prisma.user.findMany({
      where: { organizationId: user.organizationId },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
  ]);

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
                <NewUnitForm buildingId={buildingId} people={people} />
              </>
            )}
          </div>
        </div>

        {units.length === 0 ? (
          <div style={{ padding: 32, textAlign: "center", color: "#788597" }}>
            Šiame objekte dar nėra pridėtų patalpų.
          </div>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Patalpa</th>
                  <th>Tipas</th>
                  <th>Aukštas</th>
                  <th>Plotas</th>
                  <th>Skaitliuko nr.</th>
                  <th>Atsakingas asmuo</th>
                </tr>
              </thead>
              <tbody>
                {units.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <strong>Nr. {u.number}</strong>
                    </td>
                    <td>{u.type === "COMMERCIAL" ? "Komercinė" : "Gyvenamoji"}</td>
                    <td>{u.floor}</td>
                    <td>{u.area.toFixed(1)} m²</td>
                    <td>{u.meterNumber ?? <span className="muted">—</span>}</td>
                    <td>{u.responsiblePerson?.name ?? <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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
