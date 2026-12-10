"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";

export type CompanyTab = { id: string; name: string; code?: string | null; count?: number | null };

/** Frame colours by the company's place in the list (sortOrder): green, blue, amber, violet. */
const TONES = ["green", "blue", "amber", "violet"] as const;

/**
 * The invoicing companies as folder tabs, with the page's content in a frame
 * under the selected tab, coloured per company. The first company is the
 * default and keeps the address clean; other query parameters stay as they are.
 */
export function CompanyTabs({
  companies,
  activeId,
  label = "Įmonė",
  keep = true,
  actions,
  children,
}: {
  companies: CompanyTab[];
  activeId: string | null;
  label?: string;
  /** Keep the page's other query parameters (period etc.) when switching. */
  keep?: boolean;
  /** Buttons at the right end of the frame's header. */
  actions?: React.ReactNode;
  /** The page's content for the selected company. */
  children?: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  if (companies.length < 2)
    return (
      <>
        {actions && <div className="company-tabs-bar solo"><div className="company-tabs-actions">{actions}</div></div>}
        {children}
      </>
    );

  const select = (id: string) => {
    const q = new URLSearchParams(keep ? params.toString() : "");
    if (id === companies[0].id) q.delete("company");
    else q.set("company", id);
    const s = q.toString();
    router.push(s ? `${pathname}?${s}` : pathname, { scroll: false });
  };
  const index = Math.max(0, companies.findIndex((c) => c.id === activeId));
  const active = companies[index];
  const tone = (i: number) => TONES[i % TONES.length];

  return (
    <div className={`company-folder tone-${tone(index)}`}>
      <div className="company-tabs" role="tablist" aria-label={label}>
        {companies.map((c, i) => {
          const on = i === index;
          return (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={on}
              className={`company-tab tone-${tone(i)}${on ? " on" : ""}`}
              onClick={() => !on && select(c.id)}
            >
              <i aria-hidden />
              {c.name}
              {c.count != null && <em>{c.count}</em>}
            </button>
          );
        })}
      </div>
      <div className="company-frame" role="tabpanel">
        <div className="company-frame-head">
          <strong>{active.name}</strong>
          {active.code && <span>Įm.k. {active.code}</span>}
          {actions && <div className="company-tabs-actions">{actions}</div>}
        </div>
        {children}
      </div>
    </div>
  );
}
