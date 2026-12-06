import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/current-user";
import { resolvePreferredBuildingId } from "@/lib/scope";

export default async function TariffsEntryPage() {
  const user = await requireUser();
  if (!user.permissions.canViewTariffs) notFound();
  const buildingId = await resolvePreferredBuildingId(user);

  redirect(buildingId ? `/app/objects/${buildingId}/tariffs` : "/app/objects");
}
