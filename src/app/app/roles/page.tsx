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
    orderBy: { createdAt: "asc" },
  });

  const roleRows: RoleRow[] = roles.map((r) => {
    const row = { id: r.id, name: r.name, isSystem: r.isSystem } as RoleRow;
    for (const key of PERMISSION_KEYS) {
      row[key] = r[key];
    }
    return row;
  });

  return (
    <>
      <h1>Rolės ir teisės</h1>
      <div className="muted">Nustatykite, ką kiekviena vartotojų grupė gali atlikti</div>

      <RolesManager roles={roleRows} />
    </>
  );
}
