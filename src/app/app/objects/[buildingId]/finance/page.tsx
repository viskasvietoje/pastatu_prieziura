import { notFound } from "next/navigation";
import { requireUser } from "@/lib/current-user";
import { requireBuilding } from "@/lib/building-guard";
import { prisma } from "@/lib/prisma";
import { buildingFinance } from "@/lib/finance";
import { syncCurrentOccupants } from "@/lib/occupants";
import { BuildingHeader } from "@/components/building-header";
import { FinanceView } from "./finance-view";

export default async function FinancePage({
  params,
  searchParams,
}: {
  params: Promise<{ buildingId: string }>;
  searchParams: Promise<{ company?: string }>;
}) {
  const { buildingId } = await params;
  const { company: companyParam } = await searchParams;
  const user = await requireUser();
  if (!user.permissions.canViewFinance) notFound();
  const building = await requireBuilding(user, buildingId);

  // Each company that issues invoices keeps its own ledger; UAB Ka29 (the first) by default.
  const companies = await prisma.company.findMany({
    where: { organizationId: user.organizationId },
    select: { id: true, name: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
  const company = companies.find((c) => c.id === companyParam) ?? companies[0];

  await syncCurrentOccupants({ buildingId });
  const data = company
    ? await buildingFinance(buildingId, company.id)
    : { units: [], months: [], unassigned: { count: 0, milli: 0 } };

  return (
    <>
      <BuildingHeader
        name={building.name}
        logoDataUrl={building.logoDataUrl}
        subtitle={`${building.address}, ${building.city}`}
      />
      <FinanceView
        key={company?.id}
        buildingId={buildingId}
        companies={companies}
        companyId={company?.id ?? null}
        units={data.units}
        months={data.months}
        unassigned={data.unassigned}
        canManageFinance={user.permissions.canManageFinance}
      />
    </>
  );
}
