"use client";

import { useActionState, useEffect, useState, useTransition } from "react";
import { CloseIcon, EditIcon } from "@/components/icons";
import { MONTHS_LT } from "@/lib/readings";
import {
  saveTariffMonthAction,
  syncMissingTariffsAction,
  syncTariffMonthAction,
  type TariffActionResult,
} from "@/lib/actions/tariff-actions";

export type TariffRow = {
  year: number;
  month: number;
  heatingMicro: number | null;
  hotWaterMicro: number | null;
  coldWaterMicro: number | null;
  meterFeeMicro: number | null;
  electricityMicro: number | null;
  note: string | null;
  preliminary: boolean;
};

type Field = "heatingMicro" | "hotWaterMicro" | "coldWaterMicro" | "meterFeeMicro" | "electricityMicro";
const COLUMNS: Array<{ key: Field; label: string; unit: string; digits: number; source: string }> = [
  { key: "heatingMicro", label: "Šildymas", unit: "€/kWh", digits: 4, source: "Miesto gijos" },
  { key: "hotWaterMicro", label: "Karštas vanduo", unit: "€/m³", digits: 2, source: "Miesto gijos" },
  { key: "coldWaterMicro", label: "Šaltas vanduo", unit: "€/m³", digits: 2, source: "Vilniaus vandenys" },
  { key: "meterFeeMicro", label: "Skaitiklio mokestis", unit: "€/mėn.", digits: 2, source: "Vilniaus vandenys" },
  { key: "electricityMicro", label: "Elektra", unit: "€/kWh", digits: 3, source: "ESO sąskaita" },
];

const fmt = (micro: number | null, digits: number) =>
  micro === null ? null : (micro / 1_000_000).toLocaleString("lt-LT", { minimumFractionDigits: digits, maximumFractionDigits: 6 });
const label = (r: { year: number; month: number }) => `${MONTHS_LT[r.month - 1]} ${r.year}`;

export function TariffsView({
  buildingId,
  rows,
  first,
  canEdit,
}: {
  buildingId: string;
  rows: TariffRow[];
  first: { year: number; month: number };
  canEdit: boolean;
}) {
  const [editing, setEditing] = useState<TariffRow | null>(null);
  const [message, setMessage] = useState<TariffActionResult | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const missingHeat = rows.filter((r) => !r.preliminary && r.heatingMicro === null).length;
  const missingElectricity = rows.filter((r) => !r.preliminary && r.electricityMicro === null).length;

  const run = (key: string, fn: () => Promise<TariffActionResult>) => {
    setBusy(key);
    setMessage(null);
    startTransition(async () => {
      setMessage(await fn());
      setBusy(null);
    });
  };

  return (
    <div className="panel">
      <div className="panel-title">
        <div>
          <h3>Tarifai pagal mėnesius</h3>
          <span className="muted">
            Kainos be PVM. Šildymas ir karštas vanduo – Miesto gijos (verslui), šaltas vanduo ir skaitiklio mokestis – Vilniaus
            vandenys.
          </span>
        </div>
        {canEdit && (
          <button
            type="button"
            className="btn"
            disabled={busy !== null}
            onClick={() => run("all", () => syncMissingTariffsAction(buildingId, first.year, first.month))}
            title="Nuskaityti Miesto gijos kainas mėnesiams, kurie jų dar neturi"
          >
            {busy === "all" ? "Nuskaitoma…" : `⟳ Miesto gijos${missingHeat ? ` (trūksta ${missingHeat})` : ""}`}
          </button>
        )}
      </div>
      {(message || missingElectricity > 0) && (
        <div className="tariff-messages">
          {message?.error && <div className="notice error">{message.error}</div>}
          {message?.success && <div className="notice success">{message.success}</div>}
          {missingElectricity > 0 && <div className="notice">Elektros kaina nenustatyta {missingElectricity} mėn.</div>}
        </div>
      )}
      <div className="scroll">
        <table className="tariffs-table">
          <thead>
            <tr>
              <th>Mėnuo</th>
              {COLUMNS.map((c) => (
                <th key={c.key} className="num" title={c.source}>
                  {c.label}
                  <div className="th-unit">{c.unit}</div>
                </th>
              ))}
              <th>Pastaba</th>
              {canEdit && <th aria-label="Veiksmai" />}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const key = `${r.year}-${r.month}`;
              return (
                <tr key={key} className={r.preliminary ? "tariff-preliminary" : undefined}>
                  <td>
                    <strong>{label(r)}</strong>
                    {r.preliminary && <div className="muted">einamasis, kainos preliminarios</div>}
                  </td>
                  {COLUMNS.map((c) => {
                    const v = fmt(r[c.key], c.digits);
                    return (
                      <td key={c.key} className={`num${v === null && !r.preliminary ? " tariff-missing" : ""}`}>
                        {v ?? <span className="muted">—</span>}
                      </td>
                    );
                  })}
                  <td className="tariff-note">{r.note ?? <span className="muted">—</span>}</td>
                  {canEdit && (
                    <td>
                      <div className="tariff-actions">
                      <button
                        type="button"
                        className="btn small"
                        disabled={busy !== null}
                        title="Nuskaityti šio mėnesio kainas iš Miesto gijos"
                        onClick={() => run(key, () => syncTariffMonthAction(buildingId, r.year, r.month))}
                      >
                        {busy === key ? "…" : "⟳"}
                      </button>
                      <button type="button" className="btn small" onClick={() => setEditing(r)} aria-label={`Redaguoti ${label(r)}`}>
                        <EditIcon />
                      </button>
                      </div>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {editing && <EditDialog buildingId={buildingId} row={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function EditDialog({ buildingId, row, onClose }: { buildingId: string; row: TariffRow; onClose: () => void }) {
  const [state, action, pending] = useActionState(saveTariffMonthAction.bind(null, buildingId, row.year, row.month), {});
  useEffect(() => {
    if (state.success) onClose();
  }, [state, onClose]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal tariff-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>Tarifai · {label(row)}</h3>
          <button type="button" className="link-btn" onClick={onClose} aria-label="Uždaryti">
            <CloseIcon />
          </button>
        </div>
        <form action={action}>
          <div className="field-grid-2">
            {COLUMNS.map((c) => (
              <div className="field" key={c.key}>
                <label htmlFor={c.key}>
                  {c.label}, {c.unit}
                </label>
                <input
                  id={c.key}
                  name={c.key}
                  inputMode="decimal"
                  defaultValue={row[c.key] === null ? "" : String(row[c.key]! / 1_000_000).replace(".", ",")}
                  placeholder="nenustatyta"
                />
              </div>
            ))}
            <div className="field">
              <label htmlFor="note">Pastaba</label>
              <input id="note" name="note" defaultValue={row.note ?? ""} />
            </div>
          </div>
          {state.error && <div className="notice error" style={{ marginTop: 12 }}>{state.error}</div>}
          <div className="tariff-modal-actions">
            <button type="button" className="btn" onClick={onClose}>
              Atšaukti
            </button>
            <button type="submit" className="btn primary" disabled={pending}>
              {pending ? "Saugoma…" : "Išsaugoti"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
