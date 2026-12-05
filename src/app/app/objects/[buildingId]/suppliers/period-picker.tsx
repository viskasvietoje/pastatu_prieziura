"use client";

import { useEffect, useRef, useState } from "react";
import { MONTHS_LT } from "@/lib/readings";

/** A month as one number: year × 12 + (month − 1). */
export type MonthKey = number;
export type Range = { from: MonthKey; to: MonthKey };

export const keyOf = (y: number, m: number): MonthKey => y * 12 + m - 1;
export const yearOf = (k: MonthKey) => Math.floor(k / 12);
export const monthOf = (k: MonthKey) => (k % 12) + 1;
const SHORT = ["saus.", "vas.", "kov.", "bal.", "geg.", "birž.", "liep.", "rugp.", "rugs.", "spal.", "lapkr.", "gruod."];
export const shortMonth = (k: MonthKey) => SHORT[k % 12];
export const longMonth = (k: MonthKey) => `${MONTHS_LT[k % 12]} ${yearOf(k)}`;

export type Preset = { id: string; label: string; range: Range };

/** Presets relative to the current month (`current`), the last closed one being current − 1. */
export function presets(current: MonthKey, first: MonthKey): Preset[] {
  const last = current - 1;
  const q = (k: MonthKey) => k - (k % 3); // first month of k's quarter
  const y = (k: MonthKey) => k - (k % 12);
  return [
    { id: "last-month", label: "Praėjęs mėnuo", range: { from: last, to: last } },
    { id: "this-month", label: "Šis mėnuo", range: { from: current, to: current } },
    { id: "last-quarter", label: "Praėjęs ketvirtis", range: { from: q(current) - 3, to: q(current) - 1 } },
    { id: "this-quarter", label: "Šis ketvirtis", range: { from: q(current), to: q(current) + 2 } },
    { id: "last-12", label: "Paskutiniai 12 mėn.", range: { from: last - 11, to: last } },
    { id: "last-year", label: "Praėję metai", range: { from: y(current) - 12, to: y(current) - 1 } },
    { id: "this-year", label: "Šie metai", range: { from: y(current), to: y(current) + 11 } },
    { id: "all", label: "Visas laikotarpis", range: { from: Math.min(first, last), to: last } },
  ];
}

export function rangeLabel(r: Range) {
  if (r.from === r.to) return longMonth(r.from);
  if (r.from % 12 === 0 && r.to === r.from + 11) return `${yearOf(r.from)} m.`;
  if (r.from % 3 === 0 && r.to === r.from + 2) return `${yearOf(r.from)} m. ${["I", "II", "III", "IV"][(r.from % 12) / 3]} ketv.`;
  return `${shortMonth(r.from)} ${yearOf(r.from)} – ${shortMonth(r.to)} ${yearOf(r.to)}`;
}

export function PeriodPicker({
  value,
  presetId,
  options,
  onChange,
}: {
  value: Range;
  presetId: string | null;
  options: Preset[];
  onChange: (r: Range, presetId: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(yearOf(value.to));
  const [pending, setPending] = useState<MonthKey | null>(null);
  const [hover, setHover] = useState<MonthKey | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function pickMonth(k: MonthKey) {
    if (pending === null) {
      setPending(k);
      return;
    }
    onChange({ from: Math.min(pending, k), to: Math.max(pending, k) }, null);
    setPending(null);
    setOpen(false);
  }

  // While choosing the end, the range follows the pointer.
  const shown: Range =
    pending !== null ? { from: Math.min(pending, hover ?? pending), to: Math.max(pending, hover ?? pending) } : value;

  return (
    <div className="period-picker" ref={ref}>
      <button
        type="button"
        className="period-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setOpen((o) => !o);
          setYear(yearOf(value.to));
          setPending(null);
        }}
      >
        <CalendarGlyph />
        <span>{rangeLabel(value)}</span>
        <span className="period-caret" aria-hidden>
          ▾
        </span>
      </button>
      {open && (
        <div className="period-pop" role="dialog" aria-label="Laikotarpis">
          <ul className="period-presets">
            {options.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  className={presetId === p.id ? "selected" : undefined}
                  onClick={() => {
                    onChange(p.range, p.id);
                    setOpen(false);
                  }}
                >
                  <span>{p.label}</span>
                  <span className="period-preset-range">{rangeLabel(p.range)}</span>
                  {presetId === p.id && <CheckGlyph />}
                </button>
              </li>
            ))}
          </ul>
          <div className="period-custom">
            <div className="period-year">
              <button type="button" className="link-btn" onClick={() => setYear((y) => y - 1)} aria-label="Ankstesni metai">
                ‹
              </button>
              <strong>{year}</strong>
              <button type="button" className="link-btn" onClick={() => setYear((y) => y + 1)} aria-label="Kiti metai">
                ›
              </button>
            </div>
            <div className="period-months" onMouseLeave={() => setHover(null)}>
              {Array.from({ length: 12 }, (_, i) => {
                const k = keyOf(year, i + 1);
                const inRange = k >= shown.from && k <= shown.to;
                const edge = k === shown.from || k === shown.to;
                return (
                  <button
                    type="button"
                    key={k}
                    className={`${inRange ? "in-range" : ""} ${edge ? "edge" : ""}`}
                    onMouseEnter={() => setHover(k)}
                    onClick={() => pickMonth(k)}
                  >
                    {SHORT[i]}
                  </button>
                );
              })}
            </div>
            <div className="period-hint muted">
              {pending === null ? "Pasirinkite pirmą ir paskutinį mėnesį." : `Nuo ${longMonth(pending)} — pasirinkite paskutinį mėnesį.`}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function CalendarGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M3 10h18M8 3v4m8-4v4" />
    </svg>
  );
}

function CheckGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="m5 12 5 5 9-10" />
    </svg>
  );
}
