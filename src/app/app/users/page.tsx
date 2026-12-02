import { requireUser } from "@/lib/current-user";
import { prisma } from "@/lib/prisma";
import { NewUserForm } from "./new-user-form";
import { UsersManager, type UserRow } from "./users-manager";

export default async function UsersPage() {
  const user = await requireUser();
  if (!user.permissions.canAssignUsers) {
    return (
      <>
        <h1>Vartotojai</h1>
        <div className="muted">Neturite teisės valdyti vartotojų šioje organizacijoje.</div>
      </>
    );
  }

  const [users, roles, buildings] = await Promise.all([
    prisma.user.findMany({
      where: { organizationId: user.organizationId },
      include: { role: true, buildingAccess: { select: { buildingId: true } } },
      orderBy: { createdAt: "asc" },
    }),
    prisma.role.findMany({
      where: { organizationId: user.organizationId },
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
    status: u.status,
    buildingIds: u.buildingAccess.map((a) => a.buildingId),
  }));

  return (
    <>
      <h1>Vartotojai</h1>
      <div
        className="muted"
        style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}
      >
        <span>Darbuotojų paskyros, rolės ir prieiga prie objektų</span>
        <NewUserForm roles={roles} buildings={buildings} />
      </div>

      <UsersManager users={userRows} roles={roles} buildings={buildings} canEdit />
    </>
  );
}
