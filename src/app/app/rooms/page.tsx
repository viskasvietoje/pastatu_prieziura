import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/current-user";
import { resolvePreferredBuildingId } from "@/lib/scope";

export default async function RoomsEntryPage() {
  const user = await requireUser();
  if (!user.permissions.canViewData) notFound();
  const buildingId = await resolvePreferredBuildingId(user);

  redirect(buildingId ? `/app/objects/${buildingId}/rooms` : "/app/objects");
}
