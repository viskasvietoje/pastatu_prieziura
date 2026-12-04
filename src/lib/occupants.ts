import type { UnitOccupancyStatus, UnitOwnerType } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/** The first record of a unit covers everything before the first change. */
export const BEGINNING = { year: 2000, month: 1 };

export type OccupantPeriod = { id: string; fromYear: number; fromMonth: number };

export const ymKey = (year: number, month: number) => year * 12 + (month - 1);

/** Calendar month in Vilnius right now. */
export function currentCalendarMonth(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Vilnius",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  return {
    year: Number(parts.find((p) => p.type === "year")!.value),
    month: Number(parts.find((p) => p.type === "month")!.value),
  };
}

/** The occupant responsible for a billing month (records sorted oldest first). */
export function occupantFor<T extends OccupantPeriod>(sorted: T[], year: number, month: number): T | null {
  const key = ymKey(year, month);
  let found: T | null = null;
  for (const o of sorted) {
    if (ymKey(o.fromYear, o.fromMonth) <= key) found = o;
    else break;
  }
  return found ?? sorted[0] ?? null;
}

export const sortOccupants = <T extends OccupantPeriod>(list: T[]) =>
  [...list].sort((a, b) => ymKey(a.fromYear, a.fromMonth) - ymKey(b.fromYear, b.fromMonth));

type OccupantFields = {
  occupancyStatus: UnitOccupancyStatus;
  name: string | null;
  ownerType: UnitOwnerType;
  companyCode: string | null;
  vatCode: string | null;
  address: string | null;
  invoiceEmail: string | null;
  bccEmails: string[];
};

/** The unit's own fields as an occupant record (for the first record). */
export function occupantFromUnit(u: {
  occupancyStatus: UnitOccupancyStatus;
  ownerName: string | null;
  ownerType: UnitOwnerType;
  ownerCompanyCode: string | null;
  ownerVatCode: string | null;
  ownerAddress: string | null;
  invoiceEmail: string | null;
  bccEmails: string[];
}): OccupantFields {
  return {
    occupancyStatus: u.occupancyStatus,
    name: u.ownerName,
    ownerType: u.ownerType,
    companyCode: u.ownerCompanyCode,
    vatCode: u.ownerVatCode,
    address: u.ownerAddress,
    invoiceEmail: u.invoiceEmail,
    bccEmails: u.bccEmails,
  };
}

/**
 * Copies the occupant valid this month onto the unit's own fields, so a
 * change entered ahead of time takes effect when its month comes.
 */
export async function syncCurrentOccupants(where: { buildingId: string } | { unitId: string }) {
  const now = currentCalendarMonth();
  const units = await prisma.unit.findMany({
    where: "unitId" in where ? { id: where.unitId } : { buildingId: where.buildingId, occupants: { some: {} } },
    include: { occupants: true },
  });
  for (const u of units) {
    if (u.occupants.length === 0) continue;
    const cur = occupantFor(sortOccupants(u.occupants), now.year, now.month)!;
    const data = {
      occupancyStatus: cur.occupancyStatus,
      ownerName: cur.name,
      ownerType: cur.ownerType,
      ownerCompanyCode: cur.companyCode,
      ownerVatCode: cur.vatCode,
      ownerAddress: cur.address,
      invoiceEmail: cur.invoiceEmail,
      bccEmails: cur.bccEmails,
    };
    const same =
      u.occupancyStatus === data.occupancyStatus &&
      u.ownerName === data.ownerName &&
      u.ownerType === data.ownerType &&
      u.ownerCompanyCode === data.ownerCompanyCode &&
      u.ownerVatCode === data.ownerVatCode &&
      u.ownerAddress === data.ownerAddress &&
      u.invoiceEmail === data.invoiceEmail &&
      u.bccEmails.join(",") === data.bccEmails.join(",");
    if (!same) await prisma.unit.update({ where: { id: u.id }, data });
  }
}
