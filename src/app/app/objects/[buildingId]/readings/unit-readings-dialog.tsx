"use client";

import { useEffect } from "react";
import { CloseIcon } from "@/components/icons";
import { MONTHS_LT } from "@/lib/readings";
import type { UnitRow } from "./readings-grid";

type FieldKey = "coldWater" | "hotWater" | "heating" | "electricity";

const METERS: Array<{ key: FieldKey; label: string; unit: string; color: string }> = [
  { key: "coldWater", label: "Šaltas vanduo", unit: "m³", color: "#3978f5" },
  { key: "hotWater", label: "Karštas vanduo", unit: "m³", color: "#e87a58" },
  { key: "heating", label: "Šildymas", unit: "kWh", color: "#e8a52a" },
  { key: "electricity", label: "Elektra", unit: "kWh", color: "#8075ce" },
];

const numFmt = new Intl.NumberFormat("lt-LT", { maximumFractionDigits: 3 });
const fmt = (n: number | null | undefined) => (n === null || n === undefined ? "—" : numFmt.format(n));

function parse(v: string): number | null {
  if (v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

const monthName = (year: number, month: number) => `${MONTHS_LT[month - 1].toLowerCase()} ${year}`;

/**
 * One unit's readings for the selected month next to the previous ones and
 * the consumption in between. Reflects what is typed in the grid right now.
 */
export function UnitReadingsDialog({
  unit,
  year,
  month,
  onClose,
}: {
  unit: UnitRow;
  year: number;
  month: number;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const prevKey = year * 12 + month - 2; // previous month, 0-based month index
  const prevYear = Math.floor(prevKey / 12);
  const prevMonth = (prevKey % 12) + 1;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal unit-readings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="unit-readings-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <h3 id="unit-readings-title">{unit.projectNumber ?? unit.number}</h3>
            <div className="muted">
              Butas {unit.number} · {unit.area.toFixed(1)} m² · {monthName(year, month)}
            </div>
          </div>
          <button type="button" className="link-btn" onClick={onClose} aria-label="Uždaryti">
            <CloseIcon />
          </button>
        </div>

        <table className="consumption-table">
          <thead>
            <tr>
              <th>Skaitiklis</th>
              <th>Praeitas mėnuo</th>
              <th>Šis mėnuo</th>
              <th>Suvartojimas</th>
            </tr>
          </thead>
          <tbody>
            {METERS.map((m) => {
              const label = (
                <td>
                  <span style={{ color: m.color }}>●</span> {m.label}
                </td>
              );
              if (m.key === "electricity" && !unit.trackElectricity) {
                return (
                  <tr key={m.key}>
                    {label}
                    <td colSpan={3} className="muted">
                      Nesekama
                    </td>
                  </tr>
                );
              }

              // Heat by the Miesto gijos invoice: only the month's consumption.
              if (m.key === "heating" && unit.heatInvoiceKwh != null && (unit.heating === "" || unit.prefilled.heating)) {
                return (
                  <tr key={m.key}>
                    {label}
                    <td className="muted">—</td>
                    <td>
                      <span className="muted">—</span>
                      <div className="small-note">pagal Miesto gijų sąskaitą</div>
                    </td>
                    <td>
                      <strong className="consumption">{fmt(unit.heatInvoiceKwh)} kWh</strong>
                    </td>
                  </tr>
                );
              }
              const current = parse(unit[m.key]);
              // Old Google Sheets electricity is the month's consumption itself.
              if (m.key === "electricity" && unit.legacy) {
                return (
                  <tr key={m.key}>
                    {label}
                    <td className="muted">—</td>
                    <td>
                      <span className="muted">—</span>
                      <div className="small-note">senas įrašas: tik mėnesio suvartojimas</div>
                    </td>
                    <td>
                      <strong className="consumption">{fmt(current)} kWh</strong>
                    </td>
                  </tr>
                );
              }

              const prev = unit.previous[m.key];
              const from = unit.previousFrom[m.key];
              const olderSource = from && (from.year !== prevYear || from.month !== prevMonth);
              const unchanged = Boolean(unit.prefilled[m.key]);
              const diff = prev !== undefined && current !== null ? current - prev : null;
              return (
                <tr key={m.key}>
                  {label}
                  <td>
                    {fmt(prev)} {prev !== undefined && <span className="muted">{m.unit}</span>}
                    {olderSource && (
                      <div className="muted small-note">paskutinis rodmuo: {monthName(from.year, from.month)}</div>
                    )}
                  </td>
                  <td className={unchanged ? "muted" : undefined}>
                    {fmt(current)} {current !== null && <span className="muted">{m.unit}</span>}
                    {unchanged && <div className="small-note">neįvesta — laikoma, kad nepasikeitė</div>}
                  </td>
                  <td>
                    {diff === null ? (
                      "—"
                    ) : (
                      <strong className={diff < 0 ? "consumption negative" : "consumption"}>
                        {diff > 0 ? "+" : ""}
                        {fmt(Math.round(diff * 1000) / 1000)} {m.unit}
                      </strong>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
