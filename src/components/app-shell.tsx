"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { logoutAction } from "@/lib/actions/auth-actions";
import {
  OverviewIcon,
  ObjectsIcon,
  RoomsIcon,
  ReadingsIcon,
  FinanceIcon,
  TariffIcon,
  SupplierIcon,
  UsersIcon,
  RightsIcon,
  LogoutIcon,
  AdminIcon,
} from "@/components/icons";

type ShellUser = {
  name: string;
  roleName: string;
  canAssignUsers: boolean;
  canManageRoles: boolean;
  canViewFinance: boolean;
  canManageTariffs: boolean;
  isAdmin: boolean;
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
  if (pathname.startsWith("/app/admin")) return "admin";
  if (pathname.startsWith("/app/users")) return "users";
  if (pathname.startsWith("/app/roles")) return "rights";
  if (pathname.includes("/readings")) return "readings";
  if (pathname.includes("/finance")) return "finance";
  if (pathname.includes("/tariffs")) return "tariffs";
  if (pathname.includes("/suppliers")) return "suppliers";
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
        {user.canViewFinance && (
          <Link href="/app/finance" className={`nav ${active === "finance" ? "active" : ""}`}>
            <FinanceIcon />
            <span>Finansai</span>
          </Link>
        )}
        {(user.canViewFinance || user.canManageTariffs) && (
          <Link href="/app/tariffs" className={`nav ${active === "tariffs" ? "active" : ""}`}>
            <TariffIcon />
            <span>Tarifai</span>
          </Link>
        )}
        {user.canViewFinance && (
          <Link href="/app/suppliers" className={`nav ${active === "suppliers" ? "active" : ""}`}>
            <SupplierIcon />
            <span>Tiekėjai</span>
          </Link>
        )}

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
        {user.isAdmin && (
          <Link href="/app/admin" className={`nav ${active === "admin" ? "active" : ""}`}>
            <AdminIcon />
            <span>Administratoriaus panelė</span>
          </Link>
        )}

        <div className="profile">
          <div className="avatar">{initials(user.name)}</div>
          <div className="profileText">
            <strong style={{ color: "#fff", fontSize: 12 }}>{user.name}</strong>
            <div style={{ fontSize: 11 }}>{user.roleName}</div>
          </div>
          <form action={logoutAction}>
            <button type="submit" className="logout-icon-btn" aria-label="Atsijungti" title="Atsijungti">
              <LogoutIcon />
            </button>
          </form>
        </div>
      </aside>

      <main className="main">
        <div className="content">{children}</div>
      </main>
    </div>
  );
}
