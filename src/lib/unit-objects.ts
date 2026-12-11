/**
 * A unit's ESO object number („Objekto nr.“, e.g. 12291589) and meter number
 * („Skaitliuko nr.“, e.g. SAG1030100097421): how ESO and Enefit lines find
 * their unit. Older cards kept either one in „Skaitliuko nr.“, so that field
 * is also tried against the object number.
 */
import { prisma } from "@/lib/prisma";
import { meterKey, parseEsoText } from "@/lib/eso-parser";

export type UnitIds = { id: string; objectNumber: string | null; meterNumber: string | null };

export function unitMatcher<U extends UnitIds>(units: U[]) {
  const byObject = new Map<string, U>();
  const byMeter = new Map<string, U>();
  for (const u of units) {
    if (u.objectNumber) byObject.set(meterKey(u.objectNumber), u);
    if (u.meterNumber) byMeter.set(meterKey(u.meterNumber), u);
  }
  return (objectNr: string, meter?: string | null): U | null =>
    byObject.get(meterKey(objectNr)) ?? (meter ? byMeter.get(meterKey(meter)) : undefined) ?? byMeter.get(meterKey(objectNr)) ?? null;
}

/** The meter number of an ESO object, from the building's kept ESO statements (newest first). */
export async function meterOfObject(buildingId: string, objectNr: string): Promise<string | null> {
  const statements = await prisma.esoStatement.findMany({
    where: { buildingId, text: { contains: objectNr } },
    select: { text: true },
    orderBy: [{ year: "desc" }, { month: "desc" }],
    take: 3,
  });
  for (const st of statements) {
    const e = parseEsoText(st.text).entries.find((x) => x.objectNr === objectNr && x.meterNumber);
    if (e) return e.meterNumber;
  }
  return null;
}

/**
 * Fills in what a unit card is missing from an ESO statement: the object number
 * of a unit found by its meter, the meter of a unit found by its object number.
 * Nothing already there is changed. Returns how many cards got something.
 */
export async function fillUnitIds(buildingId: string, entries: Array<{ objectNr: string; meterNumber: string | null }>) {
  const units = await prisma.unit.findMany({ where: { buildingId }, select: { id: true, objectNumber: true, meterNumber: true } });
  const match = unitMatcher(units);
  const taken = new Set(units.flatMap((u) => (u.objectNumber ? [meterKey(u.objectNumber)] : [])));
  let filled = 0;
  for (const e of entries) {
    const u = match(e.objectNr, e.meterNumber);
    if (!u) continue;
    const data: { objectNumber?: string; meterNumber?: string } = {};
    if (!u.objectNumber && !taken.has(meterKey(e.objectNr))) data.objectNumber = e.objectNr;
    // A card whose „Skaitliuko nr.“ held the object number gets the real meter.
    if (e.meterNumber && (!u.meterNumber || (meterKey(u.meterNumber) === meterKey(e.objectNr) && !u.objectNumber))) data.meterNumber = e.meterNumber;
    if (!Object.keys(data).length) continue;
    await prisma.unit.update({ where: { id: u.id }, data });
    Object.assign(u, data);
    if (data.objectNumber) taken.add(meterKey(data.objectNumber));
    filled++;
  }
  return filled;
}
