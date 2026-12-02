"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/current-user";

export type ActionResult = { error?: string; success?: boolean };

export async function createBuildingAction(
  _prev: ActionResult,
  formData: FormData
): Promise<ActionResult> {
  const user = await requireUser();
  if (!user.permissions.canManageUnits) {
    return { error: "Neturite teisės pridėti objektų." };
  }

  const name = String(formData.get("name") ?? "").trim();
  const address = String(formData.get("address") ?? "").trim();
  const city = String(formData.get("city") ?? "").trim();

  if (!name || !address || !city) {
    return { error: "Prašome užpildyti visus laukus." };
  }

  const building = await prisma.building.create({
    data: { organizationId: user.organizationId, name, address, city },
  });

  // System-admin role sees every building implicitly; give the creator's own
  // access row too when their role is scoped, so they can immediately open it.
  if (user.accessibleBuildingIds !== "all") {
    await prisma.buildingAccess.create({
      data: { userId: user.id, buildingId: building.id },
    });
  }

  revalidatePath("/app/objects");
  revalidatePath("/app");
  return { success: true };
}
