"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/current-user";

export type ActionResult = { error?: string; success?: boolean };

const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const ALLOWED_LOGO_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

async function readLogoDataUrl(formData: FormData): Promise<
  { ok: true; dataUrl: string | null } | { ok: false; error: string }
> {
  const file = formData.get("logo");
  if (!(file instanceof File) || file.size === 0) {
    return { ok: true, dataUrl: null };
  }
  if (!ALLOWED_LOGO_TYPES.has(file.type)) {
    return { ok: false, error: "Logo turi būti PNG, JPG arba WEBP paveikslėlis." };
  }
  if (file.size > MAX_LOGO_BYTES) {
    return { ok: false, error: "Logo failas per didelis (daugiausia 2 MB)." };
  }
  const bytes = Buffer.from(await file.arrayBuffer());
  return { ok: true, dataUrl: `data:${file.type};base64,${bytes.toString("base64")}` };
}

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

  const logo = await readLogoDataUrl(formData);
  if (!logo.ok) {
    return { error: logo.error };
  }

  const building = await prisma.building.create({
    data: {
      organizationId: user.organizationId,
      name,
      address,
      city,
      logoDataUrl: logo.dataUrl,
    },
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

export async function updateBuildingAction(
  buildingId: string,
  _prev: ActionResult,
  formData: FormData
): Promise<ActionResult> {
  const user = await requireUser();
  if (!user.permissions.canManageUnits) {
    return { error: "Neturite teisės redaguoti objektų." };
  }

  const building = await prisma.building.findFirst({
    where: { id: buildingId, organizationId: user.organizationId },
  });
  if (!building) {
    return { error: "Objektas nerastas." };
  }

  const name = String(formData.get("name") ?? "").trim();
  const address = String(formData.get("address") ?? "").trim();
  const city = String(formData.get("city") ?? "").trim();

  if (!name || !address || !city) {
    return { error: "Prašome užpildyti visus laukus." };
  }

  const logo = await readLogoDataUrl(formData);
  if (!logo.ok) {
    return { error: logo.error };
  }

  const removeLogo = formData.get("removeLogo") === "on";

  await prisma.building.update({
    where: { id: buildingId },
    data: {
      name,
      address,
      city,
      logoDataUrl: logo.dataUrl ?? (removeLogo ? null : undefined),
    },
  });

  revalidatePath("/app/objects");
  revalidatePath("/app");
  revalidatePath(`/app/objects/${buildingId}/rooms`);
  revalidatePath(`/app/objects/${buildingId}/readings`);
  return { success: true };
}

export async function deleteBuildingAction(buildingId: string): Promise<ActionResult> {
  const user = await requireUser();
  if (!user.permissions.canManageUnits) {
    return { error: "Neturite teisės šalinti objektų." };
  }

  const building = await prisma.building.findFirst({
    where: { id: buildingId, organizationId: user.organizationId },
  });
  if (!building) {
    return { error: "Objektas nerastas." };
  }

  // Cascades: units, their meter readings, and building-access rows.
  await prisma.building.delete({ where: { id: buildingId } });

  revalidatePath("/app/objects");
  revalidatePath("/app");
  return { success: true };
}
