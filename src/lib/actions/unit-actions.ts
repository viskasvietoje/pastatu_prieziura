"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireUser, canAccessBuilding } from "@/lib/current-user";
import type { ActionResult } from "@/lib/actions/building-actions";
import { UnitOccupancyStatus, UnitOwnerType, UnitType } from "@prisma/client";

const OCCUPANCY_STATUSES = new Set<string>(Object.values(UnitOccupancyStatus));
const OWNER_TYPES = new Set<string>(Object.values(UnitOwnerType));

function stringOrNull(formData: FormData, key: string): string | null {
  const value = String(formData.get(key) ?? "").trim();
  return value || null;
}

function parseUnitFields(formData: FormData) {
  const number = String(formData.get("number") ?? "").trim();
  const floor = Number(formData.get("floor") ?? 0);
  const area = Number(formData.get("area") ?? 0);
  const type: UnitType =
    String(formData.get("type") ?? "RESIDENTIAL") === "COMMERCIAL" ? "COMMERCIAL" : "RESIDENTIAL";
  const occupancyRaw = String(formData.get("occupancyStatus") ?? "VACANT");
  const occupancyStatus: UnitOccupancyStatus = OCCUPANCY_STATUSES.has(occupancyRaw)
    ? (occupancyRaw as UnitOccupancyStatus)
    : "VACANT";
  const ownerTypeRaw = String(formData.get("ownerType") ?? "INDIVIDUAL");
  const ownerType: UnitOwnerType = OWNER_TYPES.has(ownerTypeRaw) ? (ownerTypeRaw as UnitOwnerType) : "INDIVIDUAL";

  return {
    number,
    floor,
    area,
    type,
    occupancyStatus,
    ownerName: stringOrNull(formData, "ownerName"),
    ownerType,
    ownerCompanyCode: ownerType === "COMPANY" ? stringOrNull(formData, "ownerCompanyCode") : null,
    ownerVatCode: ownerType === "COMPANY" ? stringOrNull(formData, "ownerVatCode") : null,
    projectNumber: stringOrNull(formData, "projectNumber"),
    registryNumber: stringOrNull(formData, "registryNumber"),
    uniqueNumber: stringOrNull(formData, "uniqueNumber"),
    meterNumber: stringOrNull(formData, "meterNumber"),
    trackElectricity: formData.get("trackElectricity") === "on",
  } as const;
}

export async function createUnitAction(
  _prev: ActionResult,
  formData: FormData
): Promise<ActionResult> {
  const user = await requireUser();
  const buildingId = String(formData.get("buildingId") ?? "");

  if (!user.permissions.canManageUnits || !canAccessBuilding(user, buildingId)) {
    return { error: "Neturite teisės valdyti šio objekto patalpų." };
  }

  const building = await prisma.building.findFirst({
    where: { id: buildingId, organizationId: user.organizationId },
  });
  if (!building) return { error: "Objektas nerastas." };

  const fields = parseUnitFields(formData);

  if (!fields.number || !Number.isFinite(fields.floor) || !Number.isFinite(fields.area) || fields.area <= 0) {
    return { error: "Patikrinkite patalpos numerį, aukštą ir plotą." };
  }

  const existing = await prisma.unit.findUnique({
    where: { buildingId_number: { buildingId, number: fields.number } },
  });
  if (existing) {
    return { error: `Patalpa Nr. ${fields.number} šiame objekte jau egzistuoja.` };
  }

  await prisma.unit.create({
    data: { buildingId, ...fields },
  });

  revalidatePath(`/app/objects/${buildingId}/rooms`);
  revalidatePath(`/app/objects/${buildingId}/readings`);
  revalidatePath("/app");
  return { success: true };
}

export async function updateUnitAction(
  unitId: string,
  _prev: ActionResult,
  formData: FormData
): Promise<ActionResult> {
  const user = await requireUser();

  const unit = await prisma.unit.findFirst({
    where: { id: unitId, building: { organizationId: user.organizationId } },
    select: { id: true, buildingId: true },
  });
  if (!unit) return { error: "Patalpa nerasta." };

  if (!user.permissions.canManageUnits || !canAccessBuilding(user, unit.buildingId)) {
    return { error: "Neturite teisės redaguoti šios patalpos." };
  }

  const fields = parseUnitFields(formData);

  if (!fields.number || !Number.isFinite(fields.floor) || !Number.isFinite(fields.area) || fields.area <= 0) {
    return { error: "Patikrinkite patalpos numerį, aukštą ir plotą." };
  }

  const clash = await prisma.unit.findUnique({
    where: { buildingId_number: { buildingId: unit.buildingId, number: fields.number } },
  });
  if (clash && clash.id !== unitId) {
    return { error: `Patalpa Nr. ${fields.number} šiame objekte jau egzistuoja.` };
  }

  await prisma.unit.update({
    where: { id: unitId },
    data: fields,
  });

  revalidatePath(`/app/objects/${unit.buildingId}/rooms`);
  revalidatePath(`/app/objects/${unit.buildingId}/readings`);
  return { success: true };
}
