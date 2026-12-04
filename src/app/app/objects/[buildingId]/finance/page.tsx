import { notFound } from "next/navigation";
import { requireUser } from "@/lib/current-user";
import { requireBuilding } from "@/lib/building-guard";
import { buildingFinance } from "@/lib/finance";
import { syncCurrentOccupants } from "@/lib/occupants";
import { BuildingHeader } from "@/components/building-header";
import { FinanceView } from "./finance-view";

export default async function FinancePage({ params }: { params: Promise<{ buildingId: string }> }) {
  const { buildingId } = await params;
  const user = await requireUser();
  if (!user.permissions.canViewFinance) notFound();
  const building = await requireBuilding(user, buildingId);

  await syncCurrentOccupants({ buildingId });
  const data = await buildingFinance(buildingId);

  return (
    <>
      <BuildingHeader
        name={building.name}
        logoDataUrl={building.logoDataUrl}
        subtitle={`${building.address}, ${building.city}`}
      />
      <FinanceView
        units={data.units}
        months={data.months}
        unassigned={data.unassigned}
        canManageFinance={user.permissions.canManageFinance}
      />
    </>
  );
}
