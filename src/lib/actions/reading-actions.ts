"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireUser, canAccessBuilding } from "@/lib/current-user";
import { MONTHS_LT, readingState } from "@/lib/readings";
import { isLockedMonth } from "@/lib/scope";
import { lastKnownValues } from "@/lib/last-known";
import { describeChanges, logAction } from "@/lib/audit";

export type ReadingRowInput = {
  unitId: string;
  coldWater: string;
  hotWater: string;
  heating: string;
  electricity: string;
  /** Night reading of a day/night meter (only sent for such units). */
  electricityNight?: string;
};

export type SaveReadingsResult = { error?: string; saved?: number };

const FIELDS = [
  { key: "coldWater", label: "ŠV", cumulative: true },
  { key: "hotWater", label: "KV", cumulative: true },
  { key: "heating", label: "Šildymas", cumulative: true },
  { key: "electricity", label: "Elektra", cumulative: true },
  { key: "electricityNight", label: "Elektra (naktinis)", cumulative: true },
] as const;

export async function saveReadingsAction(
  buildingId: string,
  year: number,
  month: number,
  /** Administrator switched on editing of a locked month. */
  unlockLocked: boolean,
  rows: ReadingRowInput[]
): Promise<SaveReadingsResult> {
  const user = await requireUser();
  const isAdmin = user.permissions.canApproveReadings;

  if (!user.permissions.canFillReadings || !canAccessBuilding(user, buildingId)) {
    return { error: "Neturite teisės pildyti šio objekto rodmenų." };
  }
  if (month < 1 || month > 12 || year < 2000 || year > 2100) {
    return { error: "Neteisingi metai arba mėnuo." };
  }
  if (isLockedMonth(year, month) && !(isAdmin && unlockLocked)) {
    return {
      error: isAdmin
        ? "Mėnuo užrakintas: įjunkite „Leisti redaguoti“."
        : "Šis mėnuo užrakintas: rodmenų keisti nebegalima.",
    };
  }

  const building = await prisma.building.findFirst({
    where: { id: buildingId, organizationId: user.organizationId },
    select: { name: true },
  });
  if (!building) return { error: "Objektas nerastas." };

  const unitIds = rows.map((r) => r.unitId);
  const units = await prisma.unit.findMany({
    where: { buildingId, id: { in: unitIds } },
    select: {
      id: true,
      number: true,
      projectNumber: true,
      trackElectricity: true,
      electricityTwoZone: true,
      readings: { where: { year, month } },
    },
  });
  const unitById = new Map(units.map((u) => [u.id, u]));
  const known = await lastKnownValues(
    units.map((u) => u.id),
    year,
    month
  );
  const period = `${year}-${String(month).padStart(2, "0")}`;

  let saved = 0;
  for (const row of rows) {
    const unit = unitById.get(row.unitId);
    if (!unit) continue;
    const existing = unit.readings[0];
    const previous = known.get(unit.id) ?? {};

    const values = {} as Record<(typeof FIELDS)[number]["key"], number | null>;
    for (const f of FIELDS) {
      // Not sent: the unit has no night meter (or an older page) — keep what is saved.
      if (row[f.key] === undefined) {
        values[f.key] = f.key === "electricityNight" ? (existing?.electricityNight ?? null) : null;
        continue;
      }
      const raw = row[f.key]!.trim();
      if (raw === "") {
        values[f.key] = null;
        continue;
      }
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0) return { error: `${f.label}: įveskite neneigiamą skaičių.` };
      // An untouched old consumption value isn't a meter reading to compare.
      const untouchedLegacy =
        f.key === "electricity" && existing?.electricityLegacy && existing.electricity === n;
      const prevValue = f.cumulative && !untouchedLegacy ? previous[f.key] : undefined;
      if (!isAdmin && prevValue !== undefined && n < prevValue) {
        return { error: `${f.label}: praėjusio mėnesio rodiklio parodymas buvo ${prevValue}.` };
      }
      values[f.key] = n;
    }

    const allEmpty = FIELDS.every((f) => values[f.key] === null);
    if (allEmpty && !existing) continue;

    // An old consumption value stays marked as such until someone changes it.
    const electricityLegacy =
      Boolean(existing?.electricityLegacy) && existing?.electricity === values.electricity;
    const status =
      readingState(
        { ...values, electricity: unit.electricityTwoZone && values.electricityNight === null ? null : values.electricity },
        unit.trackElectricity
      ) === "ok"
        ? "SUBMITTED"
        : "DRAFT";
    const data = {
      ...values,
      electricityLegacy,
      status,
      submittedById: user.id,
      submittedAt: new Date(),
    } as const;
    await prisma.meterReading.upsert({
      where: { unitId_year_month: { unitId: unit.id, year, month } },
      create: { unitId: unit.id, year, month, ...data },
      update: data,
    });
    saved += 1;

    const changes = describeChanges(
      FIELDS.map((f) => ({ label: f.label, from: existing?.[f.key], to: values[f.key] }))
    );
    if (changes) {
      const label = unit.projectNumber ?? unit.number;
      await logAction(
        { id: user.id, name: user.name, organizationId: user.organizationId },
        "reading.save",
        `Rodmenys ${building.name}, ${label}, ${MONTHS_LT[month - 1].toLowerCase()} ${year}: ${changes}${
          isLockedMonth(year, month) ? " (užrakintas mėnuo, taisė administratorius)" : ""
        }`,
        { entityType: "unit", entityId: unit.id, details: { period, before: existing ? {
          coldWater: existing.coldWater, hotWater: existing.hotWater, heating: existing.heating, electricity: existing.electricity, electricityNight: existing.electricityNight,
        } : null, after: values } }
      );
    }
  }

  revalidatePath(`/app/objects/${buildingId}/readings`);
  revalidatePath("/app");
  return { saved };
}
