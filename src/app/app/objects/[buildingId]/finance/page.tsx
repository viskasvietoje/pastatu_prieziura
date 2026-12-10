import { notFound } from "next/navigation";
import { buildingCompanies } from "@/lib/companies";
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
  searchParams: Promise<{ company?: string; kind?: string }>;
}) {
  const { buildingId } = await params;
  const { company: companyParam, kind: kindParam } = await searchParams;
  const user = await requireUser();
  if (!user.permissions.canViewFinance) notFound();
  const building = await requireBuilding(user, buildingId);

  // Each company that issues invoices keeps its own ledger; UAB Ka29 (the first) by default.
  const companies = await prisma.company.findMany({
    where: buildingCompanies(user.organizationId, buildingId),
    select: { id: true, name: true, legalCode: true, rentEnabled: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
  const company = companies.find((c) => c.id === companyParam) ?? companies[0];
  // Komunalinės ↔ Nuoma: separate accounts (rent only for companies that write rent invoices).
  const kind = kindParam === "rent" && company?.rentEnabled ? ("RENT" as const) : ("UTILITIES" as const);

  await syncCurrentOccupants({ buildingId });
  const data = company
    ? await buildingFinance(buildingId, company.id, new Date(), kind)
    : { units: [], months: [], unassigned: { count: 0, milli: 0 } };
  // Rent: units rented out now (and any still owing / owed rent).
  const units = kind === "RENT" ? data.units.filter((u) => u.occupancyStatus === "RENTED" || u.accounts.some((a) => a.balanceMilli !== 0)) : data.units;
  // Bank lines nobody could recognise (and those marked "ne mūsų").
  const open = company
    ? await prisma.payment.findMany({
        where: { buildingId, companyId: company.id, unitId: null },
        select: { id: true, date: true, amountMilli: true, payer: true, purpose: true, ignored: true, source: true },
        orderBy: [{ date: "desc" }, { createdAt: "desc" }],
      })
    : [];

  return (
    <>
      <BuildingHeader
        name={building.name}
        logoDataUrl={building.logoDataUrl}
        subtitle={`${building.address}, ${building.city}`}
      />
      <FinanceView
        key={`${company?.id}|${kind}`}
        kind={kind}
        rentEnabled={!!company?.rentEnabled}
        buildingId={buildingId}
        companies={companies.map((c) => ({ id: c.id, name: c.name, code: c.legalCode }))}
        companyId={company?.id ?? null}
        units={units}
        months={data.months}
        unassigned={{ count: open.filter((p) => !p.ignored).length, milli: open.filter((p) => !p.ignored).reduce((a, p) => a + p.amountMilli, 0) }}
        unassignedPayments={open.map((p) => ({
          id: p.id,
          date: p.date.toISOString().slice(0, 10),
          amountMilli: p.amountMilli,
          payer: p.payer,
          purpose: p.purpose,
          ignored: p.ignored,
          monthOnly: p.source === "SHEETS",
        }))}
        canManageFinance={user.permissions.canManageFinance}
        canAddPayments={user.permissions.canAddPayments}
      />
    </>
  );
}
