"use server";

import Papa from "papaparse";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireUser, canAccessBuilding } from "@/lib/current-user";
import { logAction } from "@/lib/audit";

export type ImportUnitsResult = {
  error?: string;
  success?: boolean;
  created?: number;
  updated?: number;
  skipped?: number;
  skippedRows?: string[];
};

function cell(row: Record<string, string>, ...keys: string[]): string {
  for (const key of keys) {
    const value = row[key];
    if (value !== undefined && value !== null) {
      const trimmed = value.trim();
      if (trimmed && trimmed.toLowerCase() !== "null") return trimmed;
    }
  }
  return "";
}

function floorFromProjectNumber(projectNumber: string): number {
  const firstPart = projectNumber.split("-")[0] ?? "";
  const match = firstPart.match(/(\d+)$/);
  return match ? parseInt(match[1], 10) : 0;
}

export async function importUnitsFromCsvAction(
  buildingId: string,
  formData: FormData
): Promise<ImportUnitsResult> {
  const user = await requireUser();
  if (!user.permissions.canManageUnits || !canAccessBuilding(user, buildingId)) {
    return { error: "Neturite teisės valdyti šio objekto patalpų." };
  }

  const building = await prisma.building.findFirst({
    where: { id: buildingId, organizationId: user.organizationId },
  });
  if (!building) return { error: "Objektas nerastas." };

  const file = formData.get("csv");
  if (!(file instanceof File) || file.size === 0) {
    return { error: "Pasirinkite CSV failą." };
  }

  const text = await file.text();
  const parsed = Papa.parse<Record<string, string>>(text, {
    header: true,
    skipEmptyLines: true,
    transformHeader: (h) => h.trim(),
  });

  if (parsed.errors.length > 0 && parsed.data.length === 0) {
    return { error: "Nepavyko perskaityti CSV failo. Patikrinkite formatą." };
  }

  let created = 0;
  let updated = 0;
  let skipped = 0;
  const skippedRows: string[] = [];

  for (const row of parsed.data) {
    const number = cell(row, "Buto nr", "Buto nr.");
    if (!number) {
      skipped += 1;
      continue;
    }

    const areaRaw = cell(row, "Kvadratūra, m2", "Kvadratūra", "Plotas");
    const area = parseFloat(areaRaw.replace(",", "."));
    if (!Number.isFinite(area) || area <= 0) {
      skipped += 1;
      skippedRows.push(`Butas ${number}: neteisingas plotas „${areaRaw}"`);
      continue;
    }

    const projectNumber = cell(row, "Buto projektinis nr", "Buto projektinis nr.") || null;
    const registryNumber = cell(row, "Registro nr", "Registro nr.") || null;
    const uniqueNumber = cell(row, "Unikalus nr", "Unikalus nr.") || null;
    // A plain number there is the ESO object number (the developer's export calls it „Skaitliuko nr.“).
    const meterCell = cell(row, "Skaitliuko nr", "Skaitliuko nr.") || null;
    const objectNumber = cell(row, "Objekto nr", "Objekto nr.") || (meterCell && /^\d{5,10}$/.test(meterCell) ? meterCell : null);
    const meterNumber = meterCell && meterCell !== objectNumber ? meterCell : null;
    const floor = projectNumber ? floorFromProjectNumber(projectNumber) : 0;

    const existing = await prisma.unit.findUnique({
      where: { buildingId_number: { buildingId, number } },
    });

    await prisma.unit.upsert({
      where: { buildingId_number: { buildingId, number } },
      create: {
        buildingId,
        number,
        floor,
        area,
        projectNumber,
        registryNumber,
        uniqueNumber,
        objectNumber,
        meterNumber,
      },
      update: {
        floor,
        area,
        projectNumber,
        registryNumber,
        uniqueNumber,
        objectNumber,
        meterNumber,
      },
    });

    if (existing) updated += 1;
    else created += 1;
  }

  await logAction(
    { id: user.id, name: user.name, organizationId: user.organizationId },
    "unit.import",
    `Patalpų importas iš CSV „${file.name}" į „${building.name}": sukurta ${created}, atnaujinta ${updated}, praleista ${skipped}`,
    { entityType: "building", entityId: buildingId }
  );

  revalidatePath(`/app/objects/${buildingId}/rooms`);
  revalidatePath(`/app/objects/${buildingId}/readings`);
  revalidatePath("/app");

  return { success: true, created, updated, skipped, skippedRows };
}
