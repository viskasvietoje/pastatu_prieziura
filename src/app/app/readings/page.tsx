import { redirect } from "next/navigation";
import { requireUser } from "@/lib/current-user";
import { resolvePreferredBuildingId } from "@/lib/scope";

export default async function ReadingsEntryPage() {
  const user = await requireUser();
  const buildingId = await resolvePreferredBuildingId(user);

  redirect(buildingId ? `/app/objects/${buildingId}/readings` : "/app/objects");
}
