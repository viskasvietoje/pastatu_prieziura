"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/current-user";
import {
  PERMISSION_KEYS,
  PERMISSION_LABELS,
  withPermission,
  type PermissionKey,
  type Permissions,
} from "@/lib/permissions";
import { logAction } from "@/lib/audit";
import type { ActionResult } from "@/lib/actions/building-actions";

type RoleResult = ActionResult & { permissions?: Permissions; roleId?: string };

const permsOf = (r: Record<PermissionKey, boolean>) =>
  Object.fromEntries(PERMISSION_KEYS.map((k) => [k, r[k]])) as Permissions;

async function manager() {
  const user = await requireUser();
  if (!user.permissions.canManageRoles) return { error: "Neturite teisės valdyti rolių." } as const;
  return { user, actor: { id: user.id, name: user.name, organizationId: user.organizationId } } as const;
}

async function editableRole(organizationId: string, roleId: string) {
  const role = await prisma.role.findFirst({ where: { id: roleId, organizationId } });
  if (!role) return { error: "Rolė nerasta." } as const;
  if (role.isSystem) return { error: "Administratoriaus rolės keisti negalima." } as const;
  return { role } as const;
}

function cleanName(raw: unknown): string | { error: string } {
  const name = String(raw ?? "").trim().replace(/\s+/g, " ");
  if (!name) return { error: "Įveskite rolės pavadinimą." };
  if (name.length > 60) return { error: "Pavadinimas per ilgas (iki 60 simbolių)." };
  return name;
}

/** Sets one permission; what it needs (or what needs it) follows along. Returns the role's flags. */
export async function toggleRolePermissionAction(roleId: string, permission: PermissionKey, value: boolean): Promise<RoleResult> {
  const m = await manager();
  if ("error" in m) return m;
  if (!PERMISSION_KEYS.includes(permission)) return { error: "Nežinoma teisė." };
  const r = await editableRole(m.user.organizationId, roleId);
  if ("error" in r) return r;

  const before = permsOf(r.role);
  const after = withPermission(before, permission, value);
  const changed = PERMISSION_KEYS.filter((k) => before[k] !== after[k]);
  if (changed.length === 0) return { success: true, permissions: after };

  await prisma.role.update({ where: { id: roleId }, data: Object.fromEntries(changed.map((k) => [k, after[k]])) });
  await logAction(
    m.actor,
    "role.update",
    `Rolė „${r.role.name}": ${changed.map((k) => `${PERMISSION_LABELS[k]} — ${after[k] ? "įjungta" : "išjungta"}`).join("; ")}`,
    { entityType: "role", entityId: roleId }
  );
  revalidatePath("/app", "layout");
  return { success: true, permissions: after };
}

/** A new role, empty or with another role's permissions. */
export async function createRoleAction(name: string, copyFromId: string | null): Promise<RoleResult> {
  const m = await manager();
  if ("error" in m) return m;
  const clean = cleanName(name);
  if (typeof clean !== "string") return clean;
  if (await prisma.role.findFirst({ where: { organizationId: m.user.organizationId, name: clean } })) {
    return { error: `Rolė „${clean}" jau yra.` };
  }
  const source = copyFromId
    ? await prisma.role.findFirst({ where: { id: copyFromId, organizationId: m.user.organizationId } })
    : null;
  // The administrator role's columns may lag behind (it has everything anyway).
  const perms = source
    ? source.isSystem
      ? (Object.fromEntries(PERMISSION_KEYS.map((k) => [k, true])) as Permissions)
      : permsOf(source)
    : (Object.fromEntries(PERMISSION_KEYS.map((k) => [k, false])) as Permissions);

  const role = await prisma.role.create({
    data: { organizationId: m.user.organizationId, name: clean, isSystem: false, ...perms },
  });
  await logAction(
    m.actor,
    "role.create",
    `Sukurta rolė „${clean}"${source ? ` (teisės nukopijuotos iš „${source.name}")` : ""}`,
    { entityType: "role", entityId: role.id }
  );
  revalidatePath("/app/roles");
  revalidatePath("/app/users");
  return { success: true, roleId: role.id, permissions: perms };
}

export async function renameRoleAction(roleId: string, name: string): Promise<RoleResult> {
  const m = await manager();
  if ("error" in m) return m;
  const r = await editableRole(m.user.organizationId, roleId);
  if ("error" in r) return r;
  const clean = cleanName(name);
  if (typeof clean !== "string") return clean;
  if (clean === r.role.name) return { success: true };
  if (await prisma.role.findFirst({ where: { organizationId: m.user.organizationId, name: clean } })) {
    return { error: `Rolė „${clean}" jau yra.` };
  }
  await prisma.role.update({ where: { id: roleId }, data: { name: clean } });
  await logAction(m.actor, "role.update", `Rolė „${r.role.name}" pervadinta į „${clean}"`, { entityType: "role", entityId: roleId });
  revalidatePath("/app", "layout");
  return { success: true };
}

/** Only a role nobody has. */
export async function deleteRoleAction(roleId: string): Promise<RoleResult> {
  const m = await manager();
  if ("error" in m) return m;
  const r = await editableRole(m.user.organizationId, roleId);
  if ("error" in r) return r;
  const users = await prisma.user.count({ where: { roleId } });
  if (users > 0) {
    return { error: `Rolę „${r.role.name}" turi ${users} vartotoj${users === 1 ? "as" : "ai"} — pirmiausia priskirkite jiems kitą rolę.` };
  }
  await prisma.role.delete({ where: { id: roleId } });
  await logAction(m.actor, "role.delete", `Ištrinta rolė „${r.role.name}"`, { entityType: "role", entityId: roleId });
  revalidatePath("/app/roles");
  revalidatePath("/app/users");
  return { success: true };
}
