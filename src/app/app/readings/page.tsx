import { redirect } from "next/navigation";
import { requireUser } from "@/lib/current-user";
import { prisma } from "@/lib/prisma";
import { buildingWhere } from "@/lib/scope";

export default async function ReadingsEntryPage() {
  const user = await requireUser();
  const building = await prisma.building.findFirst({
    where: buildingWhere(user),
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });

  redirect(building ? `/app/objects/${building.id}/readings` : "/app/objects");
}
