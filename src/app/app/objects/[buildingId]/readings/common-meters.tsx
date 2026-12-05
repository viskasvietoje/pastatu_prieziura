"use client";

import { useState, useTransition } from "react";
import { saveCommonMeterReadingsAction } from "@/lib/actions/common-meter-actions";

export type CommonMeterRow = {
  id: string;
  name: string;
  value: number | null;
  /** Last reading before this month, and which month it is from. */
  previous: { value: number; label: string } | null;
};

const num = (v: number) => v.toLocaleString("lt-LT", { maximumFractionDigits: 2 });

export function CommonMeters({
  buildingId,
  year,
  month,
  meters,
  canEdit,
  locked,
  isAdmin,
}: {
  buildingId: string;
  year: number;
  month: number;
  meters: CommonMeterRow[];
  canEdit: boolean;
  locked: boolean;
  isAdmin: boolean;
}) {
  const [values, setValues] = useState(() => Object.fromEntries(meters.map((m) => [m.id, m.value === null ? "" : String(m.value).replace(".", ",")])));
  const [unlocked, setUnlocked] = useState(false);
  const [message, setMessage] = useState<{ error?: string; ok?: string } | null>(null);
  const [pending, startTransition] = useTransition();
  if (meters.length === 0) return null;
  const editable = canEdit && (!locked || (isAdmin && unlocked));

  const save = () =>
    startTransition(async () => {
      const r = await saveCommonMeterReadingsAction(
        buildingId,
        year,
        month,
        unlocked,
        meters.map((m) => ({ meterId: m.id, value: values[m.id] ?? "" }))
      );
      setMessage(r.error ? { error: r.error } : { ok: r.saved ? "Išsaugota." : "Pakeitimų nėra." });
    });

  return (
    <div className="panel">
      <div className="panel-title">
        <div>
          <h3>Bendri skaitliukai</h3>
          <span className="muted">Elektra, kWh – skaitliuko parodymas mėnesio pabaigoje</span>
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          {locked && isAdmin && canEdit && (
            <label className="check-inline">
              <input type="checkbox" checked={unlocked} onChange={(e) => setUnlocked(e.target.checked)} />
              Leisti redaguoti
            </label>
          )}
          {editable && (
            <button type="button" className="btn primary" disabled={pending} onClick={save}>
              {pending ? "Saugoma…" : "Išsaugoti"}
            </button>
          )}
        </div>
      </div>
      {message && <div className="tariff-messages">{message.error ? <div className="notice error">{message.error}</div> : <div className="notice success">{message.ok}</div>}</div>}
      <div className="scroll">
        <table className="common-meters">
          <thead>
            <tr>
              <th>Skaitliukas</th>
              <th className="num">Ankstesnis parodymas</th>
              <th className="num">Parodymas</th>
              <th className="num">Suvartota, kWh</th>
            </tr>
          </thead>
          <tbody>
            {meters.map((m) => {
              const text = values[m.id] ?? "";
              const n = Number(text.replace(/\s/g, "").replace(",", "."));
              const used = text.trim() !== "" && Number.isFinite(n) && m.previous ? n - m.previous.value : null;
              return (
                <tr key={m.id}>
                  <td>
                    <strong>{m.name}</strong>
                  </td>
                  <td className="num">
                    {m.previous ? (
                      <>
                        {num(m.previous.value)}
                        <div className="muted">{m.previous.label}</div>
                      </>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className="num">
                    {editable ? (
                      <input
                        className="reading"
                        inputMode="decimal"
                        aria-label={`${m.name} parodymas`}
                        value={text}
                        onChange={(e) => setValues((v) => ({ ...v, [m.id]: e.target.value }))}
                      />
                    ) : m.value === null ? (
                      <span className="muted">—</span>
                    ) : (
                      num(m.value)
                    )}
                  </td>
                  <td className={`num${used !== null && used < 0 ? " amount-debt" : ""}`}>{used === null ? <span className="muted">—</span> : num(used)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
