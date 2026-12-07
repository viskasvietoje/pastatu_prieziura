"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";

export type CompanyTab = { id: string; name: string; count?: number | null };

/**
 * The invoicing companies as the page's tabs. The first company is the
 * default and keeps the address clean; other query parameters stay as they are.
 */
export function CompanyTabs({
  companies,
  activeId,
  label = "Įmonė",
  keep = true,
  children,
}: {
  companies: CompanyTab[];
  activeId: string | null;
  label?: string;
  /** Keep the page's other query parameters (period etc.) when switching. */
  keep?: boolean;
  /** Buttons at the right end of the tab bar. */
  children?: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  if (companies.length < 2)
    return children ? (
      <div className="company-tabs-bar solo">{children}</div>
    ) : null;

  const select = (id: string) => {
    const q = new URLSearchParams(keep ? params.toString() : "");
    if (id === companies[0].id) q.delete("company");
    else q.set("company", id);
    const s = q.toString();
    router.push(s ? `${pathname}?${s}` : pathname, { scroll: false });
  };

  return (
    <div className="company-tabs-bar">
      <div className="company-tabs" role="tablist" aria-label={label}>
        {companies.map((c) => {
          const on = c.id === activeId;
          return (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={on}
              className={`company-tab${on ? " on" : ""}`}
              onClick={() => !on && select(c.id)}
            >
              {c.name}
              {c.count != null && <em>{c.count}</em>}
            </button>
          );
        })}
      </div>
      {children && <div className="company-tabs-actions">{children}</div>}
    </div>
  );
}
