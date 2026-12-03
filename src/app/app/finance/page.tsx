import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/current-user";
import { resolvePreferredBuildingId } from "@/lib/scope";

export default async function FinanceEntryPage() {
  const user = await requireUser();
  if (!user.permissions.canViewFinance) notFound();
  const buildingId = await resolvePreferredBuildingId(user);

  redirect(buildingId ? `/app/objects/${buildingId}/finance` : "/app/objects");
}
