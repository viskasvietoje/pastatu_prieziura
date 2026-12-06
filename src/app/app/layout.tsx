import { requireUser } from "@/lib/current-user";
import { AppShell } from "@/components/app-shell";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();

  return (
    <AppShell
      user={{
        name: user.name,
        roleName: user.roleName,
        permissions: user.permissions,
      }}
    >
      {children}
    </AppShell>
  );
}
