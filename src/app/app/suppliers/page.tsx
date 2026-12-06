import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/current-user";
import { resolvePreferredBuildingId } from "@/lib/scope";

export default async function SuppliersEntryPage() {
  const user = await requireUser();
  if (!user.permissions.canViewSuppliers) notFound();
  const buildingId = await resolvePreferredBuildingId(user);

  redirect(buildingId ? `/app/objects/${buildingId}/suppliers` : "/app/objects");
}
