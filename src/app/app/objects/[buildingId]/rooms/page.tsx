import { notFound } from "next/navigation";
import { buildingCompanies } from "@/lib/companies";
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
    // Extra meters of a merged flat (D2-32) are only in Rodmenys.
    where: { buildingId, meterOfUnitId: null },
    include: {
      occupants: {
        select: { id: true, fromYear: true, fromMonth: true, occupancyStatus: true, name: true, invoiceEmail: true },
      },
      serviceLines: { where: { active: true }, select: { service: true, kind: true, priceMicro: true } },
      meterOf: { select: { number: true, projectNumber: true } },
    },
    orderBy: [{ floor: "asc" }, { number: "asc" }],
  });
  // „Nuomos kaina“ in the unit form: the rent terms of the company that writes rent invoices.
  const rentCompany = await prisma.company.findFirst({
    where: { ...buildingCompanies(user.organizationId, buildingId), rentEnabled: true },
    orderBy: { sortOrder: "asc" },
    select: { id: true },
  });
  const rents = rentCompany
    ? await prisma.rentAgreement.findMany({ where: { buildingId, companyId: rentCompany.id }, select: { unitId: true, amountMilli: true } })
    : [];
  const rentOf = new Map(rents.map((r) => [r.unitId, r.amountMilli]));
  // Services a unit can be ticked for (e.g. „Parkavimo vietos priežiūra“, water by meter): the companies' lines billed to units that have them.
  const optional = await prisma.companyService.findMany({
    where: { active: true, scope: "UNIT_LINE", company: buildingCompanies(user.organizationId, buildingId) },
    select: { service: true, name: true, basis: true, priceMicro: true, company: { select: { utilitiesRentedOnly: true } } },
    orderBy: { sortOrder: "asc" },
  });
  const usualServices = new Set(optional.filter((o) => !o.company.utilitiesRentedOnly).map((o) => o.service as string));
  const optionalServices = [
    ...new Map(
      optional.map((o) => [
        o.service,
        {
          service: o.service as string,
          name: o.name,
          commercial: !usualServices.has(o.service),
          unitPrice: o.service === "ADMINISTRATION" && o.basis === "AREA" && o.priceMicro === null,
        },
      ]),
    ).values(),
  ];
  // Who writes a unit's utilities invoice (ticks in the unit form).
  const invoiceCompanies = (
    await prisma.company.findMany({
      where: buildingCompanies(user.organizationId, buildingId),
      select: { id: true, name: true, seriesRented: true, seriesSold: true, utilitiesRentedOnly: true },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    })
  )
    .filter((c) => c.utilitiesRentedOnly || c.seriesRented || c.seriesSold)
    .map((c) => ({ id: c.id, name: c.name, usual: !c.utilitiesRentedOnly }));
  const rows = units.map(({ serviceLines, meterOf, ...u }) => ({
    ...u,
    meterOfLabel: meterOf ? (meterOf.projectNumber ?? meterOf.number) : null,
    rentAmountMilli: rentOf.get(u.id) ?? null,
    services: serviceLines.map((l) => l.service as string),
    adminPriceMicro: serviceLines.find((l) => l.service === "ADMINISTRATION" && l.kind === "INDIVIDUAL")?.priceMicro ?? null,
  }));

  return (
    <>
      <BuildingHeader
        name={building.name}
        logoDataUrl={building.logoDataUrl}
        subtitle={`${building.address}, ${building.city}`}
        actions={
          <>
            <span className="muted">{units.length} patalpos</span>
            {user.permissions.canManageUnits && <NewUnitForm buildingId={buildingId} rentEnabled={!!rentCompany} optionalServices={optionalServices} invoiceCompanies={invoiceCompanies} />}
          </>
        }
      />

      <div className="spaced">
        {units.length === 0 ? (
          <div className="panel" style={{ padding: 32, textAlign: "center", color: "#788597" }}>
            Šiame objekte dar nėra pridėtų patalpų.
          </div>
        ) : (
          <UnitsTable units={rows} buildingId={buildingId} canManageUnits={user.permissions.canManageUnits} rentEnabled={!!rentCompany} optionalServices={optionalServices} invoiceCompanies={invoiceCompanies} />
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
