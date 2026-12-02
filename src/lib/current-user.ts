import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import type { Permissions } from "@/lib/permissions";

export type CurrentUser = {
  id: string;
  name: string;
  email: string;
  status: "ACTIVE" | "INVITED" | "DISABLED";
  organizationId: string;
  organizationName: string;
  roleId: string;
  roleName: string;
  isSystemRole: boolean;
  permissions: Permissions;
  /** "all" for the system admin role; otherwise the explicit list of building ids the user may act on. */
  accessibleBuildingIds: "all" | string[];
};

/**
 * Looks up the signed-in user's org, role and building access fresh from the
 * database on every call, so a permission change (role toggle, building
 * reassignment) takes effect on the user's very next request — no stale JWT
 * permission bits.
 */
export async function getCurrentUser(): Promise<CurrentUser | null> {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return null;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      organization: true,
      role: true,
      buildingAccess: { select: { buildingId: true } },
    },
  });
  if (!user || user.status === "DISABLED") return null;

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    status: user.status,
    organizationId: user.organizationId,
    organizationName: user.organization.name,
    roleId: user.roleId,
    roleName: user.role.name,
    isSystemRole: user.role.isSystem,
    permissions: {
      canViewData: user.role.canViewData,
      canFillReadings: user.role.canFillReadings,
      canApproveReadings: user.role.canApproveReadings,
      canManageUnits: user.role.canManageUnits,
      canAssignUsers: user.role.canAssignUsers,
      canManageRoles: user.role.canManageRoles,
      canExportData: user.role.canExportData,
    },
    accessibleBuildingIds: user.role.isSystem
      ? "all"
      : user.buildingAccess.map((a) => a.buildingId),
  };
}

/** For Server Components / route handlers that require a signed-in user. */
export async function requireUser(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return user;
}

export function canAccessBuilding(user: CurrentUser, buildingId: string): boolean {
  return user.accessibleBuildingIds === "all" || user.accessibleBuildingIds.includes(buildingId);
}
