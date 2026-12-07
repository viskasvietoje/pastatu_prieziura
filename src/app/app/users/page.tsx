import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/current-user";
import { prisma } from "@/lib/prisma";
import { PERMISSION_KEYS, type PermissionKey } from "@/lib/permissions";
import { NewUserForm } from "./new-user-form";
import { UsersManager, type UserRow, type RoleOption } from "./users-manager";
import { RolesManager, type RoleRow } from "../roles/roles-manager";

/** Users and roles on one page: the accounts list, and the roles' permissions as a second tab. */
export default async function UsersPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const { tab: tabParam } = await searchParams;
  const user = await requireUser();
  const canUsers = user.permissions.canAssignUsers;
  const canRoles = user.permissions.canManageRoles;
  if (!canUsers && !canRoles) redirect("/app");
  const tab =
    (tabParam === "roles" && canRoles) || !canUsers ? "roles" : "users";

  const roles = await prisma.role.findMany({
    where: { organizationId: user.organizationId },
    include: { _count: { select: { users: true } } },
    orderBy: { createdAt: "asc" },
  });
  const flags = (r: (typeof roles)[number]) =>
    PERMISSION_KEYS.filter((k) => r.isSystem || r[k]) as PermissionKey[];

  const tabs = (
    <div
      className="seg-tabs page-tabs"
      role="tablist"
      aria-label="Vartotojai ir rolės"
    >
      {canUsers && (
        <Link
          href="/app/users"
          role="tab"
          aria-selected={tab === "users"}
          className={tab === "users" ? "active" : ""}
        >
          Vartotojai
        </Link>
      )}
      {canRoles && (
        <Link
          href="/app/users?tab=roles"
          role="tab"
          aria-selected={tab === "roles"}
          className={tab === "roles" ? "active" : ""}
        >
          Rolės ir teisės <span>{roles.length}</span>
        </Link>
      )}
    </div>
  );

  if (tab === "roles") {
    const roleRows: RoleRow[] = roles.map((r) => {
      const row = {
        id: r.id,
        name: r.name,
        isSystem: r.isSystem,
        users: r._count.users,
      } as RoleRow;
      // The administrator role always has everything, also flags added later.
      for (const key of PERMISSION_KEYS) row[key] = r.isSystem || r[key];
      return row;
    });
    return (
      <>
        <h1>Vartotojai</h1>
        <div className="page-head-row">
          {tabs}
          <span className="muted">
            Ko rolė negali matyti, to jos vartotojai nemato ir meniu.
          </span>
        </div>
        <RolesManager roles={roleRows} ownRoleId={user.roleId} />
      </>
    );
  }

  const [users, buildings] = await Promise.all([
    prisma.user.findMany({
      where: { organizationId: user.organizationId },
      include: { role: true, buildingAccess: { select: { buildingId: true } } },
      orderBy: { createdAt: "asc" },
    }),
    prisma.building.findMany({
      where: { organizationId: user.organizationId },
      select: { id: true, name: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);

  const userRows: UserRow[] = users.map((u) => ({
    id: u.id,
    name: u.name,
    email: u.email,
    roleId: u.roleId,
    roleName: u.role.name,
    allBuildings: u.role.isSystem,
    status: u.status,
    buildingIds: u.buildingAccess.map((a) => a.buildingId),
  }));
  const roleOptions: RoleOption[] = roles.map((r) => ({
    id: r.id,
    name: r.name,
    isSystem: r.isSystem,
    permissions: flags(r),
  }));

  return (
    <>
      <h1>Vartotojai</h1>
      <div className="page-head-row">
        {canRoles ? (
          tabs
        ) : (
          <span className="muted">
            Darbuotojų paskyros, rolės ir prieiga prie objektų
          </span>
        )}
        <NewUserForm roles={roles} buildings={buildings} />
      </div>
      <UsersManager
        users={userRows}
        roles={roleOptions}
        buildings={buildings}
        currentUserId={user.id}
        canManageRoles={canRoles}
      />
    </>
  );
}
