import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { canAccessBuilding, type CurrentUser } from "@/lib/current-user";
import type { Prisma } from "@prisma/client";

export function buildingWhere(user: CurrentUser): Prisma.BuildingWhereInput {
  const base: Prisma.BuildingWhereInput = { organizationId: user.organizationId };
  if (user.accessibleBuildingIds === "all") return base;
  return { ...base, id: { in: user.accessibleBuildingIds } };
}

/**
 * The building to send the user to from the generic "Patalpos" / "Rodmenys"
 * sidebar links: whichever one they last opened (tracked via the
 * `lastBuildingId` cookie set in proxy.ts), falling back to their first
 * accessible building if that cookie is missing, stale, or no longer theirs.
 */
export async function resolvePreferredBuildingId(user: CurrentUser): Promise<string | null> {
  const cookieStore = await cookies();
  const lastBuildingId = cookieStore.get("lastBuildingId")?.value;

  if (lastBuildingId && canAccessBuilding(user, lastBuildingId)) {
    const stillExists = await prisma.building.findFirst({
      where: { id: lastBuildingId, organizationId: user.organizationId },
      select: { id: true },
    });
    if (stillExists) return stillExists.id;
  }

  const fallback = await prisma.building.findFirst({
    where: buildingWhere(user),
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  return fallback?.id ?? null;
}

export function currentYearMonth() {
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1 };
}
