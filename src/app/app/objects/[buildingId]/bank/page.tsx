import { notFound } from "next/navigation";
import { buildingCompanies } from "@/lib/companies";
import { requireUser } from "@/lib/current-user";
import { requireBuilding } from "@/lib/building-guard";
import { prisma } from "@/lib/prisma";
import { BuildingHeader } from "@/components/building-header";
import { statementsForBuilding } from "@/lib/bank/statements";
import { BankStatementsView } from "./bank-statements-view";

export default async function BankStatementsPage({
  params,
  searchParams,
}: {
  params: Promise<{ buildingId: string }>;
  searchParams: Promise<{ company?: string }>;
}) {
  const { buildingId } = await params;
  const { company: companyParam } = await searchParams;
  const user = await requireUser();
  if (!user.permissions.canImportBank) notFound();
  const building = await requireBuilding(user, buildingId);

  const companies = await prisma.company.findMany({
    where: buildingCompanies(user.organizationId, buildingId),
    select: { id: true, name: true, legalCode: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
  const company = companies.find((c) => c.id === companyParam) ?? companies[0];
  const statements = company ? await statementsForBuilding(buildingId, company.id) : [];

  return (
    <>
      <BuildingHeader name={building.name} logoDataUrl={building.logoDataUrl} subtitle={`${building.address}, ${building.city}`} />
      <BankStatementsView
        key={company?.id}
        buildingId={buildingId}
        companies={companies}
        companyId={company?.id ?? null}
        statements={statements}
        canManage={user.permissions.canImportBank}
      />
    </>
  );
}
