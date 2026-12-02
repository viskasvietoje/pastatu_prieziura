"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/current-user";
import { canAccessBuilding } from "@/lib/current-user";
import type { ActionResult } from "@/lib/actions/building-actions";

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

  const number = String(formData.get("number") ?? "").trim();
  const floor = Number(formData.get("floor") ?? 0);
  const area = Number(formData.get("area") ?? 0);
  const type = String(formData.get("type") ?? "RESIDENTIAL");
  const responsiblePersonId = String(formData.get("responsiblePersonId") ?? "") || null;

  if (!number || !Number.isFinite(floor) || !Number.isFinite(area) || area <= 0) {
    return { error: "Patikrinkite patalpos numerį, aukštą ir plotą." };
  }

  const existing = await prisma.unit.findUnique({
    where: { buildingId_number: { buildingId, number } },
  });
  if (existing) {
    return { error: `Patalpa Nr. ${number} šiame objekte jau egzistuoja.` };
  }

  await prisma.unit.create({
    data: {
      buildingId,
      number,
      floor,
      area,
      type: type === "COMMERCIAL" ? "COMMERCIAL" : "RESIDENTIAL",
      responsiblePersonId,
    },
  });

  revalidatePath(`/app/objects/${buildingId}/rooms`);
  revalidatePath(`/app/objects/${buildingId}/readings`);
  revalidatePath("/app");
  return { success: true };
}
