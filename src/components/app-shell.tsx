"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { logoutAction } from "@/lib/actions/auth-actions";
import {
  OverviewIcon,
  ObjectsIcon,
  RoomsIcon,
  ReadingsIcon,
  UsersIcon,
  RightsIcon,
} from "@/components/icons";

type ShellUser = {
  name: string;
  roleName: string;
  organizationName: string;
  canAssignUsers: boolean;
  canManageRoles: boolean;
};

function initials(name: string) {
  return name
    .split(" ")
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

function activeSection(pathname: string) {
  if (pathname.startsWith("/app/users")) return "users";
  if (pathname.startsWith("/app/roles")) return "rights";
  if (pathname.includes("/readings")) return "readings";
  if (pathname.includes("/rooms")) return "rooms";
  if (pathname.startsWith("/app/objects")) return "objects";
  return "overview";
}

export function AppShell({ user, children }: { user: ShellUser; children: React.ReactNode }) {
  const pathname = usePathname();
  const active = activeSection(pathname);

  return (
    <div className="shell">
      <aside className="sidebar">
        <Link href="/app" className="brand">
          <span className="logo">
            <ObjectsIcon />
          </span>
          <span className="brandname">
            Pastatai.
          </span>
        </Link>

        <div className="tiny">Darbo erdvė</div>
        <Link href="/app" className={`nav ${active === "overview" ? "active" : ""}`}>
          <OverviewIcon />
          <span>Apžvalga</span>
        </Link>
        <Link href="/app/objects" className={`nav ${active === "objects" ? "active" : ""}`}>
          <ObjectsIcon />
          <span>Objektai</span>
        </Link>
        <Link href="/app/rooms" className={`nav ${active === "rooms" ? "active" : ""}`}>
          <RoomsIcon />
          <span>Patalpos / butai</span>
        </Link>
        <Link href="/app/readings" className={`nav ${active === "readings" ? "active" : ""}`}>
          <ReadingsIcon />
          <span>Rodmenys</span>
        </Link>

        <div className="tiny">Administravimas</div>
        <Link
          href={user.canAssignUsers ? "/app/users" : "#"}
          aria-disabled={!user.canAssignUsers}
          className={`nav ${active === "users" ? "active" : ""} ${!user.canAssignUsers ? "disabled" : ""}`}
        >
          <UsersIcon />
          <span>Vartotojai</span>
        </Link>
        <Link
          href={user.canManageRoles ? "/app/roles" : "#"}
          aria-disabled={!user.canManageRoles}
          className={`nav ${active === "rights" ? "active" : ""} ${!user.canManageRoles ? "disabled" : ""}`}
        >
          <RightsIcon />
          <span>Rolės ir teisės</span>
        </Link>

        <div className="profile">
          <div className="avatar">{initials(user.name)}</div>
          <div className="profileText">
            <strong style={{ color: "#fff", fontSize: 12 }}>{user.name}</strong>
            <div style={{ fontSize: 11 }}>{user.roleName}</div>
          </div>
        </div>
      </aside>

      <main className="main">
        <div className="header">
          <div>
            <strong style={{ fontSize: 14 }}>{user.organizationName}</strong>
          </div>
          <form action={logoutAction}>
            <button type="submit" className="btn small">
              Atsijungti
            </button>
          </form>
        </div>
        <div className="content">{children}</div>
      </main>
    </div>
  );
}
