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

/** Readings for a month can be entered until this day of the following month. */
export const LOCK_DAY = 20;

function vilniusToday() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Vilnius",
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(new Date());
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return { year: get("year"), month: get("month"), day: get("day") };
}

/**
 * The month whose readings are being filled in right now: last month until
 * the 20th (Lithuanian time), after that the current month. So on 3 Dec it is
 * November, and from 20 Dec November is closed and December is open.
 */
export function reportingYearMonth() {
  const t = vilniusToday();
  return t.day >= LOCK_DAY ? { year: t.year, month: t.month } : previousYearMonth(t.year, t.month);
}

/** Months before the reporting month are closed and can no longer be changed. */
export function isLockedMonth(year: number, month: number) {
  const r = reportingYearMonth();
  return year * 12 + month < r.year * 12 + r.month;
}

export function previousYearMonth(year: number, month: number) {
  return month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
}
