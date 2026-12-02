"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/current-user";
import { PERMISSION_KEYS, type PermissionKey } from "@/lib/permissions";
import type { ActionResult } from "@/lib/actions/building-actions";

export async function toggleRolePermissionAction(
  roleId: string,
  permission: PermissionKey,
  value: boolean
): Promise<ActionResult> {
  const user = await requireUser();
  if (!user.permissions.canManageRoles) {
    return { error: "Neturite teisės valdyti rolių." };
  }
  if (!PERMISSION_KEYS.includes(permission)) {
    return { error: "Nežinoma teisė." };
  }

  const role = await prisma.role.findFirst({
    where: { id: roleId, organizationId: user.organizationId },
  });
  if (!role) return { error: "Rolė nerasta." };
  if (role.isSystem) return { error: "Administratoriaus rolės negalima redaguoti." };

  await prisma.role.update({ where: { id: roleId }, data: { [permission]: value } });

  revalidatePath("/app/roles");
  return { success: true };
}
