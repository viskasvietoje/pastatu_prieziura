"use client";

import { useEffect, useState } from "react";
import { applyHeatAllocationsAction } from "@/lib/actions/heat-actions";
import type { HeatScan, HeatScanRow } from "@/lib/heat-scan";
import { MONTHS_LT } from "@/lib/readings";
import { CloseIcon } from "@/components/icons";

const numFmt = new Intl.NumberFormat("lt-LT", { maximumFractionDigits: 3 });
const fmt = (n: number | null | undefined) => (n === null || n === undefined ? "—" : numFmt.format(n));

const same = (r: HeatScanRow) =>
  !!r.current &&
  r.current.heatingKwh === r.heatingKwh &&
  r.current.hotWaterHeatKwh === r.hotWaterHeatKwh &&
  r.current.commonKwh === r.commonKwh;

/** The heat of a Miesto gijos invoice's premises: matched to units by the unique number; approved by hand. */
export function HeatScanDialog({ buildingId, scan, onClose }: { buildingId: string; scan: HeatScan; onClose: () => void }) {
  const [unitOf, setUnitOf] = useState<string[]>(() => scan.rows.map((r) => r.unitId ?? ""));
  const [selected, setSelected] = useState<Set<number>>(
    () => new Set(scan.rows.flatMap((r, i) => (r.unitId && !same(r) ? [i] : []))),
  );
  const [done, setDone] = useState<Set<number>>(new Set());
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const labelOf = new Map(scan.units.map((u) => [u.id, u.label]));
  const chosen = unitOf.filter(Boolean);
  const twice = new Set(chosen.filter((id, i) => chosen.indexOf(id) !== i));
  const ready = [...selected].filter((i) => unitOf[i] && !twice.has(unitOf[i]));

  function toggle(i: number, on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(i);
      else next.delete(i);
      return next;
    });
  }

  async function approve() {
    if (!ready.length) return;
    setSaving(true);
    setMessage(null);
    const r = await applyHeatAllocationsAction(
      buildingId,
      scan.year,
      scan.month,
      ready.map((i) => {
        const b = scan.rows[i];
        return {
          unitId: unitOf[i],
          uniqueNumber: b.uniqueNumber,
          heatingKwh: b.heatingKwh,
          hotWaterHeatKwh: b.hotWaterHeatKwh,
          commonKwh: b.commonKwh,
          lossesKwh: b.lossesKwh,
        };
      }),
    );
    setSaving(false);
    if (r.error) return setMessage({ ok: false, text: r.error });
    setDone((prev) => new Set([...prev, ...ready]));
    setSelected(new Set());
    setMessage({ ok: true, text: `Įrašyta: ${r.applied}.` });
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal eso-modal" role="dialog" aria-modal="true" aria-label="Miesto gijų šiluma" onClick={(e) => e.stopPropagation()}>
        <div className="panel eso-card">
          <div className="panel-title">
            <div>
              <h3>Miesto gijos: patalpų šiluma</h3>
              <div className="muted">
                {MONTHS_LT[scan.month - 1]} {scan.year} · priskirta pagal unikalų nr. · {scan.rows.length} patalpos
              </div>
            </div>
            <button type="button" className="link-btn" onClick={onClose} aria-label="Uždaryti">
              <CloseIcon />
            </button>
          </div>
          <div className="scroll">
            <table className="eso-table">
              <thead>
                <tr>
                  <th />
                  <th>Sąskaitoje</th>
                  <th>Patalpa</th>
                  <th className="num">Šildymas, kWh</th>
                  <th className="num">Karštam vandeniui, kWh</th>
                  <th className="num">Bendroms reikmėms, kWh</th>
                  <th className="num">Sistemoje dabar</th>
                </tr>
              </thead>
              <tbody>
                {scan.rows.map((r, i) => (
                  <tr key={i} className={selected.has(i) ? "selected" : undefined}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Patvirtinti ${r.uniqueNumber}`}
                        checked={selected.has(i)}
                        disabled={!unitOf[i]}
                        onChange={(e) => toggle(i, e.target.checked)}
                      />
                    </td>
                    <td>
                      <strong>{r.address || "—"}</strong>
                      <div className="muted small-note">
                        Unik. nr. {r.uniqueNumber}
                        {r.area !== null ? ` · ${fmt(r.area)} m²` : ""}
                      </div>
                    </td>
                    <td>
                      {r.unitId ? (
                        <strong>{labelOf.get(r.unitId) ?? "?"}</strong>
                      ) : (
                        <select
                          aria-label={`Kam priskirti ${r.uniqueNumber}`}
                          value={unitOf[i]}
                          onChange={(e) => {
                            const v = e.target.value;
                            setUnitOf((prev) => prev.map((x, j) => (j === i ? v : x)));
                            toggle(i, !!v);
                          }}
                        >
                          <option value="">Priskirti…</option>
                          {scan.units.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.label}
                              {u.uniqueNumber ? ` (${u.uniqueNumber})` : ""}
                            </option>
                          ))}
                        </select>
                      )}
                      {unitOf[i] && twice.has(unitOf[i]) && <div className="eso-warn">Ta pati patalpa pasirinkta kelis kartus</div>}
                      {done.has(i) && <div className="eso-message ok">Įrašyta</div>}
                    </td>
                    <td className="num">{fmt(r.heatingKwh)}</td>
                    <td className="num">{fmt(r.hotWaterHeatKwh)}</td>
                    <td className="num">{fmt(r.commonKwh)}</td>
                    <td className="num">
                      {r.current ? (
                        <span className={same(r) ? "muted" : undefined}>
                          {fmt(r.current.heatingKwh)} / {fmt(r.current.hotWaterHeatKwh)} / {fmt(r.current.commonKwh)}
                          {same(r) && <div className="small-note">sutampa</div>}
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="foot">
            <button type="button" className="btn primary" disabled={saving || ready.length === 0} onClick={approve}>
              {saving ? "Saugoma…" : `Patvirtinti ir įrašyti (${ready.length})`}
            </button>
            {message && <span className={`eso-message ${message.ok ? "ok" : "error"}`}>{message.text}</span>}
          </div>
        </div>
      </div>
    </div>
  );
}
