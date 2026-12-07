"use server";

import bcrypt from "bcryptjs";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/current-user";
import { describeChanges, logAction } from "@/lib/audit";
import type { ActionResult } from "@/lib/actions/building-actions";

export async function createUserAction(
  _prev: ActionResult,
  formData: FormData
): Promise<ActionResult> {
  const user = await requireUser();
  if (!user.permissions.canAssignUsers) {
    return { error: "Neturite teisės valdyti vartotojų." };
  }

  const name = String(formData.get("name") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const roleId = String(formData.get("roleId") ?? "");
  const buildingIds = formData.getAll("buildingIds").map(String);

  if (!name || !email || !roleId) {
    return { error: "Prašome užpildyti visus laukus." };
  }

  const role = await prisma.role.findFirst({
    where: { id: roleId, organizationId: user.organizationId },
  });
  if (!role) return { error: "Pasirinkta rolė nerasta." };

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) return { error: "Vartotojas su šiuo el. paštu jau egzistuoja." };

  // Temporary random password — in production this would be an email invite
  // link where the person sets their own password.
  const tempPassword = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  const passwordHash = await bcrypt.hash(tempPassword, 12);

  const validBuildingIds = buildingIds.length
    ? (
        await prisma.building.findMany({
          where: { id: { in: buildingIds }, organizationId: user.organizationId },
          select: { id: true },
        })
      ).map((b) => b.id)
    : [];

  const createdUser = await prisma.user.create({
    data: {
      organizationId: user.organizationId,
      roleId,
      name,
      email,
      passwordHash,
      status: "INVITED",
      buildingAccess: { create: validBuildingIds.map((id) => ({ buildingId: id })) },
    },
  });

  const buildingNames = validBuildingIds.length
    ? (await prisma.building.findMany({ where: { id: { in: validBuildingIds } }, select: { name: true } }))
        .map((b) => b.name)
        .join(", ")
    : "—";
  await logAction(
    { id: user.id, name: user.name, organizationId: user.organizationId },
    "user.create",
    `Pakviestas vartotojas ${name} (${email}), rolė „${role.name}", objektai: ${buildingNames}`,
    { entityType: "user", entityId: createdUser.id }
  );

  revalidatePath("/app/users");
  return { success: true };
}

export async function updateUserAccessAction(
  targetUserId: string,
  roleId: string,
  buildingIds: string[]
): Promise<ActionResult> {
  const user = await requireUser();
  if (!user.permissions.canAssignUsers) {
    return { error: "Neturite teisės valdyti vartotojų." };
  }

  const target = await prisma.user.findFirst({
    where: { id: targetUserId, organizationId: user.organizationId },
    include: { role: { select: { name: true } }, buildingAccess: { include: { building: { select: { name: true } } } } },
  });
  if (!target) return { error: "Vartotojas nerastas." };

  const role = await prisma.role.findFirst({
    where: { id: roleId, organizationId: user.organizationId },
  });
  if (!role) return { error: "Pasirinkta rolė nerasta." };

  const validBuildingIds = buildingIds.length
    ? (
        await prisma.building.findMany({
          where: { id: { in: buildingIds }, organizationId: user.organizationId },
          select: { id: true },
        })
      ).map((b) => b.id)
    : [];

  await prisma.$transaction([
    prisma.user.update({ where: { id: targetUserId }, data: { roleId } }),
    prisma.buildingAccess.deleteMany({ where: { userId: targetUserId } }),
    prisma.buildingAccess.createMany({
      data: validBuildingIds.map((buildingId) => ({ userId: targetUserId, buildingId })),
    }),
  ]);

  const names = (ids: string[]) =>
    ids.length
      ? prisma.building
          .findMany({ where: { id: { in: ids } }, select: { name: true }, orderBy: { name: "asc" } })
          .then((bs) => bs.map((b) => b.name).join(", "))
      : Promise.resolve("");
  const beforeBuildings = target.buildingAccess
    .map((a) => a.building.name)
    .sort((a, b) => a.localeCompare(b, "lt"))
    .join(", ");
  const changes = describeChanges([
    { label: "Rolė", from: target.role.name, to: role.name },
    { label: "Objektai", from: beforeBuildings, to: await names(validBuildingIds) },
  ]);
  if (changes) {
    await logAction(
      { id: user.id, name: user.name, organizationId: user.organizationId },
      "user.update",
      `Vartotojas ${target.name} (${target.email}): ${changes}`,
      { entityType: "user", entityId: targetUserId }
    );
  }

  revalidatePath("/app/users");
  return { success: true };
}

export type UserAccountInput = {
  name: string;
  email: string;
  roleId: string;
  active: boolean;
  buildingIds: string[];
  /** Empty: unchanged. */
  newPassword: string;
};

/** Everything about another user's account in one save (Vartotojai → Valdyti). */
export async function updateUserAccountAction(targetUserId: string, input: UserAccountInput): Promise<ActionResult> {
  const user = await requireUser();
  if (!user.permissions.canAssignUsers) return { error: "Neturite teisės valdyti vartotojų." };

  const target = await prisma.user.findFirst({
    where: { id: targetUserId, organizationId: user.organizationId },
    include: { role: { select: { name: true } } },
  });
  if (!target) return { error: "Vartotojas nerastas." };

  const name = input.name.trim().replace(/\s+/g, " ");
  const email = input.email.trim().toLowerCase();
  if (!name) return { error: "Įveskite vardą ir pavardę." };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Neteisingas el. pašto adresas." };
  if (email !== target.email && (await prisma.user.findUnique({ where: { email } }))) {
    return { error: "Vartotojas su šiuo el. paštu jau yra." };
  }
  const self = target.id === user.id;
  if (self && !input.active) return { error: "Savo paskyros išjungti negalima." };
  if (self && input.roleId !== target.roleId) return { error: "Savo rolės pakeisti negalima — paprašykite kito administratoriaus." };
  if (input.newPassword && input.newPassword.length < 8) return { error: "Slaptažodis turi būti bent 8 simbolių." };

  const result = await updateUserAccessAction(targetUserId, input.roleId, input.buildingIds);
  if (result.error) return result;

  const status = input.active ? (target.status === "DISABLED" ? "ACTIVE" : target.status) : "DISABLED";
  await prisma.user.update({
    where: { id: targetUserId },
    data: {
      name,
      email,
      status,
      ...(input.newPassword ? { passwordHash: await bcrypt.hash(input.newPassword, 12) } : {}),
    },
  });
  const changes = describeChanges([
    { label: "Vardas", from: target.name, to: name },
    { label: "El. paštas", from: target.email, to: email },
    { label: "Būsena", from: target.status === "DISABLED" ? "išjungta" : "aktyvi", to: status === "DISABLED" ? "išjungta" : "aktyvi" },
  ]);
  if (changes || input.newPassword) {
    await logAction(
      { id: user.id, name: user.name, organizationId: user.organizationId },
      "user.update",
      `Vartotojas ${name} (${email}): ${[changes, input.newPassword ? "nustatytas naujas slaptažodis" : ""].filter(Boolean).join("; ")}`,
      { entityType: "user", entityId: targetUserId }
    );
  }
  revalidatePath("/app/users");
  return { success: true };
}
