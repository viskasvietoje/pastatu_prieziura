"use client";

import { useEffect, useRef, useState } from "react";
import { MONTHS_LT } from "@/lib/readings";
import {
  CalendarIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
} from "@/components/icons";

const SHORT = [
  "Sau",
  "Vas",
  "Kov",
  "Bal",
  "Geg",
  "Bir",
  "Lie",
  "Rgp",
  "Rgs",
  "Spa",
  "Lap",
  "Gru",
];

/** "2026-11" → "2026 Lapkritis"; "2026" → "2026 m." */
export const monthLabel = (ym: string) =>
  ym.length === 4
    ? `${ym} m.`
    : `${ym.slice(0, 4)} ${MONTHS_LT[Number(ym.slice(5, 7)) - 1] ?? ""}`;

/**
 * One button with the chosen month („2026 Lapkritis“); a calendar pops up to
 * pick another: years with arrows, months in a grid. `value` is "YYYY-MM",
 * or "" for every period when `allLabel` is given (a whole year too with `allowYear`).
 */
export function MonthPicker({
  value,
  onChange,
  label,
  max,
  min,
  marked,
  markedLabel,
  allLabel,
  allowYear,
}: {
  value: string;
  onChange: (ym: string) => void;
  label?: string;
  /** Latest month that can be picked ("YYYY-MM"). */
  max?: string;
  min?: string;
  /** Months with a dot (e.g. invoices sent). */
  marked?: string[];
  markedLabel?: string;
  /** Offers "every period" (value ""). */
  allLabel?: string;
  allowYear?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const shownYear = Number(
    (value || max || new Date().toISOString()).slice(0, 4),
  );
  const [year, setYear] = useState(shownYear);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (
        e instanceof KeyboardEvent
          ? e.key === "Escape"
          : !box.current?.contains(e.target as Node)
      )
        setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  const marks = new Set(marked ?? []);
  const minYear = min ? Number(min.slice(0, 4)) : -Infinity;
  const maxYear = max ? Number(max.slice(0, 4)) : Infinity;
  const pick = (v: string) => {
    onChange(v);
    setOpen(false);
  };
  const text = value ? monthLabel(value) : (allLabel ?? "—");

  return (
    <div className="month-picker" ref={box}>
      {label && <span className="month-picker-label">{label}</span>}
      <div className="month-picker-anchor">
        <button
          type="button"
          className={`month-picker-btn${open ? " open" : ""}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => {
            setYear(shownYear);
            setOpen((o) => !o);
          }}
        >
          <CalendarIcon />
          <span>{text}</span>
          <ChevronDownIcon className="month-picker-caret" />
        </button>
        {open && (
          <div
            className="month-pop"
            role="dialog"
            aria-label={label ?? "Mėnuo"}
          >
            <div className="month-pop-head">
              <button
                type="button"
                className="month-nav"
                aria-label="Ankstesni metai"
                disabled={year <= minYear}
                onClick={() => setYear(year - 1)}
              >
                <ChevronLeftIcon />
              </button>
              {allowYear ? (
                <button
                  type="button"
                  className={`month-pop-year${value === String(year) ? " on" : ""}`}
                  onClick={() => pick(String(year))}
                  title={`Visi ${year} m.`}
                >
                  {year}
                </button>
              ) : (
                <strong className="month-pop-year">{year}</strong>
              )}
              <button
                type="button"
                className="month-nav"
                aria-label="Kiti metai"
                disabled={year >= maxYear}
                onClick={() => setYear(year + 1)}
              >
                <ChevronRightIcon />
              </button>
            </div>
            <div className="month-grid">
              {SHORT.map((m, i) => {
                const ym = `${year}-${String(i + 1).padStart(2, "0")}`;
                const off = (max && ym > max) || (min && ym < min);
                return (
                  <button
                    key={ym}
                    type="button"
                    className={`month-cell${ym === value ? " on" : ""}`}
                    disabled={!!off}
                    title={MONTHS_LT[i]}
                    onClick={() => pick(ym)}
                  >
                    {m}
                    {marks.has(ym) && <i className="month-dot" />}
                  </button>
                );
              })}
            </div>
            {(allLabel || (marked && markedLabel)) && (
              <div className="month-pop-foot">
                {marked && markedLabel && (
                  <span className="muted">
                    <i className="month-dot static" /> {markedLabel}
                  </span>
                )}
                {allLabel && (
                  <button
                    type="button"
                    className={`link-btn${value === "" ? " on" : ""}`}
                    onClick={() => pick("")}
                  >
                    {allLabel}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
