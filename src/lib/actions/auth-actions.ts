"use server";

import { signOut } from "@/auth";
import { getCurrentUser } from "@/lib/current-user";
import { logAction } from "@/lib/audit";

export async function logoutAction() {
  const user = await getCurrentUser();
  if (user) {
    await logAction(
      { id: user.id, name: user.name, organizationId: user.organizationId },
      "auth.logout",
      `Atsijungė ${user.email}`,
      { entityType: "user", entityId: user.id }
    );
  }
  await signOut({ redirectTo: "/login" });
}
