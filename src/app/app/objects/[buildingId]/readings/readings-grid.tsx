"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { saveReadingsAction } from "@/lib/actions/reading-actions";
import { MONTHS_LT, readingState, type ReadingState } from "@/lib/readings";

type FieldKey = "coldWater" | "hotWater" | "heating" | "electricity";
type MeterKey = "coldWater" | "hotWater" | "heating";

export type UnitRow = {
  id: string;
  number: string;
  projectNumber: string | null;
  floor: number;
  area: number;
  trackElectricity: boolean;
  coldWater: string;
  hotWater: string;
  heating: string;
  electricity: string;
  /** Fields showing last month's reading because nothing is saved for this month yet. */
  prefilled: Partial<Record<FieldKey, boolean>>;
  /** Last month's cumulative readings: this month may not go below them. */
  previous: Partial<Record<MeterKey, number>>;
};

const FIELDS: Array<{ key: FieldKey; label: string; unit: string; color: string }> = [
  { key: "coldWater", label: "Šaltas vanduo", unit: "m³", color: "#3978f5" },
  { key: "hotWater", label: "Karštas vanduo", unit: "m³", color: "#e87a58" },
  { key: "heating", label: "Šildymas", unit: "kWh", color: "#e8a52a" },
  { key: "electricity", label: "Elektra", unit: "kWh", color: "#8075ce" },
];

const SAVE_DELAY_MS = 700;

// Prefilled (last month's) values don't count until someone confirms or changes them.
const rowState = (row: UnitRow): ReadingState =>
  readingState(
    {
      coldWater: row.prefilled.coldWater ? "" : row.coldWater,
      hotWater: row.prefilled.hotWater ? "" : row.hotWater,
      heating: row.prefilled.heating ? "" : row.heating,
      electricity: row.electricity,
    },
    row.trackElectricity
  );

/** null = fine; otherwise why the value can't be saved as-is. */
function fieldProblem(row: UnitRow, key: FieldKey): { message: string; hard: boolean } | null {
  const raw = row[key].trim();
  if (raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return { message: "Įveskite neneigiamą skaičių", hard: true };
  if (key !== "electricity") {
    const prev = row.previous[key];
    if (prev !== undefined && n < prev) {
      return { message: `Praėjusio mėnesio rodiklio parodymas buvo ${prev}`, hard: false };
    }
  }
  return null;
}

const STATE_LABEL: Record<ReadingState, string> = {
  ok: "Užpildyta",
  pending: "Nepilna",
  empty: "Neužpildyta",
};
const STATE_CLASS: Record<ReadingState, string> = { ok: "ok", pending: "pending", empty: "empty" };

type SaveStatus = { state: "saving" | "saved" | "error"; message?: string };

export function ReadingsGrid({
  buildingId,
  year,
  month,
  statusFilter,
  initialUnits,
  canEdit,
  locked,
  isAdmin,
}: {
  buildingId: string;
  year: number;
  month: number;
  statusFilter: string;
  initialUnits: UnitRow[];
  canEdit: boolean;
  locked: boolean;
  isAdmin: boolean;
}) {
  const router = useRouter();
  const [units, setUnits] = useState(initialUnits);
  const [saveStatus, setSaveStatus] = useState<Record<string, SaveStatus>>({});

  const unitsRef = useRef(units);
  useEffect(() => {
    unitsRef.current = units;
  }, [units]);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const queue = useRef(new Map<string, Promise<void>>());

  function saveRow(unitId: string) {
    const run = async () => {
      const row = unitsRef.current.find((u) => u.id === unitId);
      if (!row) return;
      const problems = FIELDS.map((f) => fieldProblem(row, f.key)).filter((p) => p !== null);
      const blocking = problems.find((p) => p.hard || !isAdmin);
      if (blocking) {
        setSaveStatus((s) => ({ ...s, [unitId]: { state: "error", message: "Neišsaugota" } }));
        return;
      }
      setSaveStatus((s) => ({ ...s, [unitId]: { state: "saving" } }));
      const result = await saveReadingsAction(buildingId, year, month, [
        {
          unitId,
          coldWater: row.coldWater,
          hotWater: row.hotWater,
          heating: row.heating,
          electricity: row.electricity,
        },
      ]);
      if (result.error) {
        setSaveStatus((s) => ({ ...s, [unitId]: { state: "error", message: result.error } }));
        return;
      }
      setUnits((prev) => prev.map((u) => (u.id === unitId ? { ...u, prefilled: {} } : u)));
      setSaveStatus((s) => ({ ...s, [unitId]: { state: "saved" } }));
    };
    // One save at a time per row, in order, so a slow request can't overwrite a newer one.
    const next = (queue.current.get(unitId) ?? Promise.resolve()).then(run, run);
    queue.current.set(unitId, next);
  }

  function flush(unitId: string) {
    const t = timers.current.get(unitId);
    if (t === undefined) return;
    clearTimeout(t);
    timers.current.delete(unitId);
    saveRow(unitId);
  }

  // Leaving the page (e.g. switching month) saves whatever is still pending.
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const [unitId, t] of pending) {
        clearTimeout(t);
        saveRow(unitId);
      }
      pending.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function setField(unitId: string, field: FieldKey, value: string) {
    const next = unitsRef.current.map((u) =>
      u.id === unitId ? { ...u, [field]: value, prefilled: { ...u.prefilled, [field]: false } } : u
    );
    unitsRef.current = next;
    setUnits(next);
    const t = timers.current.get(unitId);
    if (t !== undefined) clearTimeout(t);
    timers.current.set(
      unitId,
      setTimeout(() => {
        timers.current.delete(unitId);
        saveRow(unitId);
      }, SAVE_DELAY_MS)
    );
  }

  function navigate(params: Record<string, string>) {
    const sp = new URLSearchParams({ year: String(year), month: String(month), status: statusFilter, ...params });
    router.push(`/app/objects/${buildingId}/readings?${sp.toString()}`);
  }

  const filtered = useMemo(
    () => units.filter((u) => statusFilter === "all" || rowState(u) === statusFilter),
    [units, statusFilter]
  );

  const completedCount = units.filter((u) => rowState(u) === "ok").length;
  const pct = units.length === 0 ? 0 : Math.round((completedCount / units.length) * 100);

  const notice = locked
    ? isAdmin
      ? "Mėnuo užrakintas. Kaip administratorius galite taisyti — pakeitimai išsaugomi automatiškai."
      : "Mėnuo užrakintas: rodmenis gali taisyti tik administratorius."
    : "Pakeitimai išsaugomi automatiškai. Pilki skaičiai — praeito mėnesio parodymai.";

  return (
    <div className="panel">
      <div className="panel-title">
        <h3>Mėnesio rodmenys</h3>
        <span className="muted">
          {year} m. · {MONTHS_LT[month - 1]}
          {locked && <span className="pill empty" style={{ marginLeft: 8 }}>Užrakinta</span>}
        </span>
      </div>

      <div className="filters">
        <div className="field">
          <label htmlFor="year">Metai</label>
          <select id="year" value={year} onChange={(e) => navigate({ year: e.target.value })}>
            {[year + 1, year, year - 1, year - 2].map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="month">Mėnuo</label>
          <select id="month" value={month} onChange={(e) => navigate({ month: e.target.value })}>
            {MONTHS_LT.map((m, i) => (
              <option key={m} value={i + 1}>
                {m}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="status">Būsena</label>
          <select id="status" value={statusFilter} onChange={(e) => navigate({ status: e.target.value })}>
            <option value="all">Visos būsenos</option>
            <option value="ok">Užpildyta</option>
            <option value="pending">Nepilna</option>
            <option value="empty">Neužpildyta</option>
          </select>
        </div>
      </div>

      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>Patalpa</th>
              {FIELDS.map((f) => (
                <th key={f.key}>
                  <span style={{ color: f.color }}>●</span> {f.label}
                  <br />
                  <span className="muted">{f.unit}</span>
                </th>
              ))}
              <th>Būsena</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ padding: 24, textAlign: "center" }}>
                  Pagal šį filtrą duomenų nėra.
                </td>
              </tr>
            ) : (
              filtered.map((u) => {
                const state = rowState(u);
                const status = saveStatus[u.id];
                return (
                  <tr key={u.id}>
                    <td>
                      <strong>{u.projectNumber ?? u.number}</strong>
                      <div className="muted">{u.area.toFixed(1)} m²</div>
                    </td>
                    {FIELDS.map((f) => {
                      const untracked = f.key === "electricity" && !u.trackElectricity;
                      const prefilled = Boolean(u.prefilled[f.key]);
                      const problem = fieldProblem(u, f.key);
                      return (
                        <td key={f.key} className="reading-cell">
                          <input
                            aria-label={`Butas ${u.number}, ${f.label}`}
                            aria-invalid={problem ? true : undefined}
                            className={`reading${prefilled ? " prefilled" : ""}${problem ? " invalid" : ""}`}
                            type="number"
                            min={0}
                            step="any"
                            value={u[f.key]}
                            placeholder={untracked ? "nesekama" : "–"}
                            title={
                              untracked
                                ? "Elektra šiam butui nesekama"
                                : prefilled
                                  ? "Praeito mėnesio parodymas — pakoreguokite"
                                  : undefined
                            }
                            disabled={!canEdit || untracked}
                            onChange={(e) => setField(u.id, f.key, e.target.value)}
                            onBlur={() => flush(u.id)}
                          />
                          {problem && <div className="field-error" role="alert">{problem.message}</div>}
                        </td>
                      );
                    })}
                    <td>
                      <span className={`pill ${STATE_CLASS[state]}`}>{STATE_LABEL[state]}</span>
                      {status && (
                        <div className={`save-status ${status.state}`}>
                          {status.state === "saving" ? "Saugoma…" : status.state === "saved" ? "✓ Išsaugota" : status.message}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div className="foot">
        <span className="notice" role="status">
          {notice}
        </span>
      </div>

      <div className="bottom-note">
        Užpildyta {completedCount} / {units.length} ({pct}%)
      </div>
    </div>
  );
}
