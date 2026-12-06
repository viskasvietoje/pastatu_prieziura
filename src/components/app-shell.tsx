"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { logoutAction } from "@/lib/actions/auth-actions";
import type { Permissions } from "@/lib/permissions";
import {
  OverviewIcon,
  ObjectsIcon,
  RoomsIcon,
  ReadingsIcon,
  FinanceIcon,
  InvoiceSendIcon,
  BankIcon,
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
  permissions: Permissions;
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
  if (pathname.includes("/billing")) return "billing";
  if (pathname.includes("/bank")) return "bank";
  if (pathname.includes("/tariffs")) return "tariffs";
  if (pathname.includes("/suppliers")) return "suppliers";
  if (pathname.includes("/rooms")) return "rooms";
  if (pathname.startsWith("/app/objects")) return "objects";
  return "overview";
}

export function AppShell({ user, children }: { user: ShellUser; children: React.ReactNode }) {
  const pathname = usePathname();
  const active = activeSection(pathname);
  const p = user.permissions;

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
        {p.canViewData && (
          <Link href="/app/rooms" className={`nav ${active === "rooms" ? "active" : ""}`}>
            <RoomsIcon />
            <span>Patalpos / butai</span>
          </Link>
        )}
        {p.canViewReadings && (
          <Link href="/app/readings" className={`nav ${active === "readings" ? "active" : ""}`}>
            <ReadingsIcon />
            <span>Rodmenys</span>
          </Link>
        )}
        {p.canViewFinance && (
          <Link href="/app/finance" className={`nav ${active === "finance" ? "active" : ""}`}>
            <FinanceIcon />
            <span>Finansai</span>
          </Link>
        )}
        {p.canViewFinance && (
          <Link href="/app/billing" className={`nav ${active === "billing" ? "active" : ""}`}>
            <InvoiceSendIcon />
            <span>Sąskaitos</span>
          </Link>
        )}
        {p.canViewFinance && (
          <Link href="/app/bank" className={`nav ${active === "bank" ? "active" : ""}`}>
            <BankIcon />
            <span>Banko išrašai</span>
          </Link>
        )}
        {p.canViewTariffs && (
          <Link href="/app/tariffs" className={`nav ${active === "tariffs" ? "active" : ""}`}>
            <TariffIcon />
            <span>Tarifai</span>
          </Link>
        )}
        {p.canViewSuppliers && (
          <Link href="/app/suppliers" className={`nav ${active === "suppliers" ? "active" : ""}`}>
            <SupplierIcon />
            <span>Tiekėjai</span>
          </Link>
        )}

        {(p.canAssignUsers || p.canManageRoles || p.canViewAuditLog || p.canImportEso) && <div className="tiny">Administravimas</div>}
        {p.canAssignUsers && (
          <Link href="/app/users" className={`nav ${active === "users" ? "active" : ""}`}>
            <UsersIcon />
            <span>Vartotojai</span>
          </Link>
        )}
        {p.canManageRoles && (
          <Link href="/app/roles" className={`nav ${active === "rights" ? "active" : ""}`}>
            <RightsIcon />
            <span>Rolės ir teisės</span>
          </Link>
        )}
        {(p.canViewAuditLog || p.canImportEso) && (
          <Link href={p.canViewAuditLog ? "/app/admin" : "/app/admin/eso"} className={`nav ${active === "admin" ? "active" : ""}`}>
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
