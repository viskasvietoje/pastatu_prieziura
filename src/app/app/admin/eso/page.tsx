import { requireUser } from "@/lib/current-user";
import { prisma } from "@/lib/prisma";
import { resolvePreferredBuildingId } from "@/lib/scope";
import { AdminTabs } from "../admin-tabs";
import { EsoImport } from "./eso-import";

export default async function EsoPage() {
  const user = await requireUser();
  if (!user.permissions.canImportEso) {
    return (
      <>
        <h1>Administratoriaus panelė</h1>
        <div className="muted">Ši sritis prieinama tik administratoriui.</div>
      </>
    );
  }

  const [buildings, preferred] = await Promise.all([
    prisma.building.findMany({
      where: { organizationId: user.organizationId },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    resolvePreferredBuildingId(user),
  ]);

  return (
    <>
      <h1>Administratoriaus panelė</h1>
      <AdminTabs active="eso" />
      <div className="muted" style={{ marginBottom: 16, maxWidth: 820 }}>
        Įkelkite ESO išplėstinę skaičiuotę (PDF). Sistema nuskaito kiekvieno buto elektros skaitliuko parodymus
        „nuo“ ir „iki“ ir palygina skirtumą su sistemoje įrašytu senu mėnesio suvartojimu. Niekas neįrašoma, kol
        nepatvirtinate: patvirtinus seną suvartojimą pakeičia parodymas „iki“.
      </div>
      <EsoImport buildings={buildings} defaultBuildingId={preferred ?? buildings[0]?.id ?? ""} />
    </>
  );
}
