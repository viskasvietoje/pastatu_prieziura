"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireUser, canAccessBuilding } from "@/lib/current-user";
import { readingState } from "@/lib/readings";
import { isLockedMonth } from "@/lib/scope";

export type ReadingRowInput = {
  unitId: string;
  coldWater: string;
  hotWater: string;
  heating: string;
  electricity: string;
};

export type SaveReadingsResult = { error?: string; saved?: number };

function parseField(v: string): number | null {
  const trimmed = v.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

export async function saveReadingsAction(
  buildingId: string,
  year: number,
  month: number,
  rows: ReadingRowInput[]
): Promise<SaveReadingsResult> {
  const user = await requireUser();

  if (!user.permissions.canFillReadings || !canAccessBuilding(user, buildingId)) {
    return { error: "Neturite teisės pildyti šio objekto rodmenų." };
  }
  if (month < 1 || month > 12 || year < 2000 || year > 2100) {
    return { error: "Neteisingi metai arba mėnuo." };
  }
  if (isLockedMonth(year, month)) {
    return { error: "Šis mėnuo užrakintas: rodmenų keisti nebegalima." };
  }

  const units = await prisma.unit.findMany({
    where: { buildingId, building: { organizationId: user.organizationId } },
    select: { id: true, trackElectricity: true },
  });
  const trackByUnit = new Map(units.map((u) => [u.id, u.trackElectricity]));

  let saved = 0;
  for (const row of rows) {
    if (!trackByUnit.has(row.unitId)) continue;

    const hasAnyRawValue = [row.coldWater, row.hotWater, row.heating, row.electricity].some(
      (v) => v.trim() !== ""
    );
    if (!hasAnyRawValue) continue;

    const coldWater = parseField(row.coldWater);
    const hotWater = parseField(row.hotWater);
    const heating = parseField(row.heating);
    const electricity = parseField(row.electricity);

    const allFilled =
      readingState({ coldWater, hotWater, heating, electricity }, trackByUnit.get(row.unitId)!) === "ok";

    await prisma.meterReading.upsert({
      where: { unitId_year_month: { unitId: row.unitId, year, month } },
      create: {
        unitId: row.unitId,
        year,
        month,
        coldWater,
        hotWater,
        heating,
        electricity,
        status: allFilled ? "SUBMITTED" : "DRAFT",
        submittedById: user.id,
        submittedAt: new Date(),
      },
      update: {
        coldWater,
        hotWater,
        heating,
        electricity,
        status: allFilled ? "SUBMITTED" : "DRAFT",
        submittedById: user.id,
        submittedAt: new Date(),
      },
    });
    saved += 1;
  }

  revalidatePath(`/app/objects/${buildingId}/readings`);
  revalidatePath("/app");
  return { saved };
}
