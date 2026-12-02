import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { canAccessBuilding, type CurrentUser } from "@/lib/current-user";

export async function requireBuilding(user: CurrentUser, buildingId: string) {
  const building = await prisma.building.findFirst({
    where: { id: buildingId, organizationId: user.organizationId },
  });
  if (!building || !canAccessBuilding(user, building.id)) {
    notFound();
  }
  return building;
}
