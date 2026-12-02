import type { CurrentUser } from "@/lib/current-user";
import type { Prisma } from "@prisma/client";

export function buildingWhere(user: CurrentUser): Prisma.BuildingWhereInput {
  const base: Prisma.BuildingWhereInput = { organizationId: user.organizationId };
  if (user.accessibleBuildingIds === "all") return base;
  return { ...base, id: { in: user.accessibleBuildingIds } };
}

export function currentYearMonth() {
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1 };
}
