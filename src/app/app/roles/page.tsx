import { requireUser } from "@/lib/current-user";
import { prisma } from "@/lib/prisma";
import { PERMISSION_KEYS } from "@/lib/permissions";
import { RolesManager, type RoleRow } from "./roles-manager";

export default async function RolesPage() {
  const user = await requireUser();
  if (!user.permissions.canManageRoles) {
    return (
      <>
        <h1>Rolės ir teisės</h1>
        <div className="muted">Neturite teisės valdyti rolių šioje organizacijoje.</div>
      </>
    );
  }

  const roles = await prisma.role.findMany({
    where: { organizationId: user.organizationId },
    include: { _count: { select: { users: true } } },
    orderBy: { createdAt: "asc" },
  });

  const roleRows: RoleRow[] = roles.map((r) => {
    const row = { id: r.id, name: r.name, isSystem: r.isSystem, users: r._count.users } as RoleRow;
    // The administrator role always has everything, also flags added later.
    for (const key of PERMISSION_KEYS) row[key] = r.isSystem || r[key];
    return row;
  });

  return (
    <>
      <h1>Rolės ir teisės</h1>
      <div className="muted">
        Sukurkite roles ir pažymėkite, ką kiekviena gali daryti. Ko rolė negali matyti, to jos vartotojai nemato ir meniu.
      </div>

      <RolesManager roles={roleRows} ownRoleId={user.roleId} />
    </>
  );
}
