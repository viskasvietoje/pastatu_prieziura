import Link from "next/link";

export function AdminTabs({ active }: { active: "log" | "eso" }) {
  return (
    <nav className="admin-tabs" aria-label="Administratoriaus panelės skiltys">
      <Link href="/app/admin" className={active === "log" ? "active" : ""} aria-current={active === "log" ? "page" : undefined}>
        Veiksmų žurnalas
      </Link>
      <Link
        href="/app/admin/eso"
        className={active === "eso" ? "active" : ""}
        aria-current={active === "eso" ? "page" : undefined}
      >
        ESO sąskaitos
      </Link>
    </nav>
  );
}
