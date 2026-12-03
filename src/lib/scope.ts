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

/**
 * The month whose readings are being filled in right now: readings are
 * reported for the previous calendar month (usually by the 10th), so in
 * December the reporting month is November.
 */
export function reportingYearMonth() {
  const now = new Date();
  const month = now.getMonth(); // 0-based, i.e. already "previous month" as 1-based
  return month === 0 ? { year: now.getFullYear() - 1, month: 12 } : { year: now.getFullYear(), month };
}

/** Months before the reporting month are closed and can no longer be changed. */
export function isLockedMonth(year: number, month: number) {
  const r = reportingYearMonth();
  return year * 12 + month < r.year * 12 + r.month;
}

export function previousYearMonth(year: number, month: number) {
  return month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
}
