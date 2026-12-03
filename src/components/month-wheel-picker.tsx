"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MONTHS_LT } from "@/lib/readings";

const ITEM_H = 40;
const VISIBLE = 5; // odd: the middle row is the selection
const PAD = ((VISIBLE - 1) / 2) * ITEM_H;

/**
 * Choosing a period reloads the page (and this picker with it). This carries
 * "the wheels were open" over to the new instance so they stay on screen.
 */
let reopenAfterNavigation = false;

type WheelItem = { value: number; label: string; muted?: boolean };

/** One scroll-snapping column, drawn like the iPhone date wheel. */
function Wheel({
  items,
  value,
  onChange,
  label,
}: {
  items: WheelItem[];
  value: number;
  onChange: (v: number) => void;
  label: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const frame = useRef(0);
  const [scrollTop, setScrollTop] = useState(() => Math.max(0, items.findIndex((i) => i.value === value)) * ITEM_H);

  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = scrollTop;
    // Only on mount: afterwards the user drives the scroll position.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(
    () => () => {
      clearTimeout(settle.current);
      cancelAnimationFrame(frame.current);
    },
    []
  );

  function onScroll() {
    const el = ref.current;
    if (!el) return;
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => setScrollTop(el.scrollTop));
    clearTimeout(settle.current);
    settle.current = setTimeout(() => {
      const i = Math.min(items.length - 1, Math.max(0, Math.round(el.scrollTop / ITEM_H)));
      if (items[i].value !== value) onChange(items[i].value);
    }, 90);
  }

  function scrollToIndex(i: number) {
    const clamped = Math.min(items.length - 1, Math.max(0, i));
    ref.current?.scrollTo({ top: clamped * ITEM_H, behavior: "smooth" });
  }

  const selectedIndex = items.findIndex((i) => i.value === value);

  return (
    <div
      ref={ref}
      className="wheel"
      role="listbox"
      aria-label={label}
      tabIndex={0}
      style={{ height: VISIBLE * ITEM_H }}
      onScroll={onScroll}
      onKeyDown={(e) => {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          scrollToIndex(selectedIndex + 1);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          scrollToIndex(selectedIndex - 1);
        }
      }}
    >
      <div style={{ height: PAD }} aria-hidden />
      {items.map((item, i) => {
        const offset = (i * ITEM_H - scrollTop) / ITEM_H;
        const dist = Math.min(Math.abs(offset), 3);
        return (
          <div
            key={item.value}
            role="option"
            aria-selected={item.value === value}
            className={`wheel-item${item.value === value ? " selected" : ""}${item.muted ? " muted" : ""}`}
            style={{
              height: ITEM_H,
              transform: `rotateX(${-offset * 20}deg) scale(${1 - dist * 0.05})`,
              opacity: 1 - dist * 0.28,
            }}
            onClick={() => scrollToIndex(i)}
          >
            {item.label}
          </div>
        );
      })}
      <div style={{ height: PAD }} aria-hidden />
    </div>
  );
}

/**
 * Month + year chooser: a button that opens two wheels; the page switches as
 * soon as a wheel comes to rest. Arrows either side step one month back or
 * forward without opening it.
 */
export function MonthWheelPicker({
  year,
  month,
  years,
  isLocked,
  onChange,
}: {
  year: number;
  month: number;
  years: number[];
  isLocked: (year: number, month: number) => boolean;
  onChange: (year: number, month: number) => void;
}) {
  const [open, setOpen] = useState(() => reopenAfterNavigation);
  const [draft, setDraft] = useState({ year, month });
  const draftRef = useRef(draft);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    reopenAfterNavigation = false;
  }, []);

  function pick(next: { year: number; month: number }) {
    draftRef.current = next;
    setDraft(next);
    if (next.year === year && next.month === month) return;
    reopenAfterNavigation = true;
    onChange(next.year, next.month);
  }

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function step(delta: number) {
    const k = year * 12 + (month - 1) + delta;
    const y = Math.floor(k / 12);
    if (!years.includes(y)) return;
    onChange(y, (k % 12) + 1);
  }

  const first = years[0] * 12;
  const last = years[years.length - 1] * 12 + 11;
  const current = year * 12 + month - 1;

  return (
    <div className="month-picker" ref={rootRef}>
      <button
        type="button"
        className="btn month-step"
        aria-label="Ankstesnis mėnuo"
        disabled={current <= first}
        onClick={() => step(-1)}
      >
        ‹
      </button>
      <button
        type="button"
        className="month-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          draftRef.current = { year, month };
          setDraft({ year, month });
          setOpen((o) => !o);
        }}
      >
        <span className="month-trigger-label">
          {year} m. {MONTHS_LT[month - 1].toLowerCase()}
        </span>
        <span aria-hidden className="month-trigger-caret">▾</span>
      </button>
      <button
        type="button"
        className="btn month-step"
        aria-label="Kitas mėnuo"
        disabled={current >= last}
        onClick={() => step(1)}
      >
        ›
      </button>

      {open && (
        <div className="month-popover" role="dialog" aria-label="Pasirinkite laikotarpį">
          <div className="wheels">
            <div className="wheel-band" aria-hidden />
            <Wheel
              label="Metai"
              items={years.map((y) => ({ value: y, label: String(y) }))}
              value={draft.year}
              onChange={(y) => pick({ ...draftRef.current, year: y })}
            />
            <Wheel
              label="Mėnuo"
              items={MONTHS_LT.map((m, i) => ({ value: i + 1, label: m, muted: isLocked(draft.year, i + 1) }))}
              value={draft.month}
              onChange={(m) => pick({ ...draftRef.current, month: m })}
            />
          </div>
        </div>
      )}
    </div>
  );
}
