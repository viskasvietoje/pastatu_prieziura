import Link from "next/link";
import { requireUser } from "@/lib/current-user";

export async function AdminTabs({ active }: { active: "log" | "eso" }) {
  const { permissions: p } = await requireUser();
  return (
    <nav className="admin-tabs" aria-label="Administratoriaus panelės skiltys">
      {p.canViewAuditLog && (
      <Link href="/app/admin" className={active === "log" ? "active" : ""} aria-current={active === "log" ? "page" : undefined}>
        Veiksmų žurnalas
      </Link>
      )}
      {p.canImportEso && (
      <Link
        href="/app/admin/eso"
        className={active === "eso" ? "active" : ""}
        aria-current={active === "eso" ? "page" : undefined}
      >
        ESO sąskaitos
      </Link>
      )}
    </nav>
  );
}
