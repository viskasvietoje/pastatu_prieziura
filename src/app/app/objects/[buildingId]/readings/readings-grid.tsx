"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { saveReadingsAction } from "@/lib/actions/reading-actions";
import { MONTHS_LT, readingState, type ReadingState } from "@/lib/readings";
import { MonthWheelPicker } from "@/components/month-wheel-picker";
import { SortIcon, SortUpIcon, SortDownIcon } from "@/components/icons";
import { UnitReadingsDialog } from "./unit-readings-dialog";

type FieldKey = "coldWater" | "hotWater" | "heating" | "electricity" | "electricityNight";

export type UnitRow = {
  id: string;
  number: string;
  projectNumber: string | null;
  floor: number;
  area: number;
  trackElectricity: boolean;
  /** Extra meters of this (merged) unit: billed on its invoice. */
  meterOfLabel?: string | null;
  /** How a shared meter is counted on the invoice. */
  meterNote?: string | null;
  coldWater: string;
  hotWater: string;
  heating: string;
  electricity: string;
  /** A day/night meter: `electricity` is the day reading, this the night one. */
  electricityTwoZone?: boolean;
  electricityNight: string;
  /** Fields showing last month's reading because nothing is saved for this month yet. */
  prefilled: Partial<Record<FieldKey, boolean>>;
  /** Last known meter readings: this month may not go below them. */
  previous: Partial<Record<FieldKey, number>>;
  /** Month each `previous` value was read in (it can be older than last month). */
  previousFrom: Partial<Record<FieldKey, { year: number; month: number }>>;
  /** Electricity holds an old Google Sheets value: that month's consumption, not a meter reading. */
  legacy: boolean;
  /** The month's heat by the Miesto gijos invoice (no heat meter of ours): consumption, kWh. */
  heatInvoiceKwh?: number | null;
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
      electricity:
        (row.prefilled.electricity ? "" : row.electricity) === "" ||
        (row.electricityTwoZone && (row.prefilled.electricityNight ? "" : row.electricityNight) === "")
          ? ""
          : row.electricity,
    },
    row.trackElectricity
  );

/** null = fine; otherwise why the value can't be saved as-is. */
function fieldProblem(row: UnitRow, key: FieldKey): { message: string; hard: boolean } | null {
  if (row.prefilled[key]) return null;
  if (key === "electricity" && row.legacy) return null;
  const raw = row[key].trim();
  if (raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return { message: "Įveskite neneigiamą skaičių", hard: true };
  const prev = row.previous[key];
  if (prev !== undefined && n < prev) {
    return { message: `Praėjusio mėnesio rodiklio parodymas buvo ${prev}`, hard: false };
  }
  return null;
}

const STATE_LABEL: Record<ReadingState, string> = {
  ok: "Užpildyta",
  pending: "Nepilna",
  empty: "Neužpildyta",
};
const STATE_CLASS: Record<ReadingState, string> = { ok: "ok", pending: "pending", empty: "empty" };

type SortKey = "projectNumber" | "state";
const STATE_ORDER: Record<ReadingState, number> = { ok: 0, pending: 1, empty: 2 };
const unitLabel = (u: UnitRow) => u.projectNumber ?? u.number;
/** "A1-02" → "A": the building section (korpusas) is the project number's first letter. */
const sectionOf = (u: UnitRow) => /^[A-Za-zĄČĘĖĮŠŲŪŽąčęėįšųūž]/.exec(u.projectNumber?.trim() ?? "")?.[0].toUpperCase() ?? null;
const naturalCompare = (a: string, b: string) => a.localeCompare(b, "lt", { numeric: true, sensitivity: "base" });

type SaveStatus = { state: "saving" | "saved" | "error"; message?: string };

export function ReadingsGrid({
  buildingId,
  year,
  month,
  statusFilter,
  sectionFilter,
  initialUnits,
  canFill,
  locked,
  isAdmin,
  years,
  reporting,
}: {
  buildingId: string;
  year: number;
  month: number;
  statusFilter: string;
  /** Korpusas letter, or "all". */
  sectionFilter: string;
  initialUnits: UnitRow[];
  /** The user's role may fill readings at all. */
  canFill: boolean;
  locked: boolean;
  isAdmin: boolean;
  years: number[];
  /** The open month; everything before it is locked. */
  reporting: { year: number; month: number };
}) {
  const router = useRouter();
  // Locked months stay read-only even for the administrator until they switch this on.
  const [unlocked, setUnlocked] = useState(false);
  const canEdit = canFill && (!locked || (isAdmin && unlocked));
  const [units, setUnits] = useState(initialUnits);
  const [saveStatus, setSaveStatus] = useState<Record<string, SaveStatus>>({});

  const unitsRef = useRef(units);
  useEffect(() => {
    unitsRef.current = units;
  }, [units]);
  const unlockedRef = useRef(unlocked);
  useEffect(() => {
    unlockedRef.current = unlocked;
  }, [unlocked]);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const queue = useRef(new Map<string, Promise<void>>());

  function saveRow(unitId: string) {
    const run = async () => {
      const row = unitsRef.current.find((u) => u.id === unitId);
      if (!row) return;
      const problems = [...FIELDS.map((f) => f.key), ...(row.electricityTwoZone ? (["electricityNight"] as const) : [])]
        .map((k) => fieldProblem(row, k))
        .filter((p) => p !== null);
      const blocking = problems.find((p) => p.hard || !isAdmin);
      if (blocking) {
        setSaveStatus((s) => ({ ...s, [unitId]: { state: "error", message: "Neišsaugota" } }));
        return;
      }
      setSaveStatus((s) => ({ ...s, [unitId]: { state: "saving" } }));
      const result = await saveReadingsAction(buildingId, year, month, unlockedRef.current, [
        // Grey suggestions aren't readings: left empty they mean "unchanged".
        {
          unitId,
          coldWater: row.prefilled.coldWater ? "" : row.coldWater,
          hotWater: row.prefilled.hotWater ? "" : row.hotWater,
          heating: row.prefilled.heating ? "" : row.heating,
          electricity: row.prefilled.electricity ? "" : row.electricity,
          ...(row.electricityTwoZone ? { electricityNight: row.prefilled.electricityNight ? "" : row.electricityNight } : {}),
        },
      ]);
      if (result.error) {
        setSaveStatus((s) => ({ ...s, [unitId]: { state: "error", message: result.error } }));
        return;
      }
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
      u.id === unitId
        ? {
            ...u,
            [field]: value,
            prefilled: { ...u.prefilled, [field]: false },
            legacy: field === "electricity" ? false : u.legacy,
          }
        : u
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
    const sp = new URLSearchParams({
      year: String(year),
      month: String(month),
      status: statusFilter,
      korpusas: sectionFilter,
      ...params,
    });
    router.push(`/app/objects/${buildingId}/readings?${sp.toString()}`);
  }

  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "projectNumber", dir: 1 });
  // Status is sorted by a snapshot taken when the header is clicked, so a row
  // doesn't jump away while someone is typing into it.
  const [openUnitId, setOpenUnitId] = useState<string | null>(null);
  const openUnit = openUnitId ? units.find((u) => u.id === openUnitId) : undefined;
  const [stateSnapshot, setStateSnapshot] = useState<Record<string, ReadingState>>({});

  function toggleSort(key: SortKey) {
    if (key === "state") setStateSnapshot(Object.fromEntries(units.map((u) => [u.id, rowState(u)])));
    setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: 1 }));
  }

  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/[\s-]+/g, "");
    const rows = units.filter(
      (u) =>
        (!q ||
          [u.number, u.projectNumber, u.meterOfLabel].some((v) => v?.toLowerCase().replace(/[\s-]+/g, "").includes(q))) &&
        (statusFilter === "all" || rowState(u) === statusFilter) &&
        (sectionFilter === "all" || sectionOf(u) === sectionFilter)
    );
    return rows.sort((a, b) => {
      if (sort.key === "state") {
        const sa = STATE_ORDER[stateSnapshot[a.id] ?? rowState(a)];
        const sb = STATE_ORDER[stateSnapshot[b.id] ?? rowState(b)];
        if (sa !== sb) return (sa - sb) * sort.dir;
        return naturalCompare(unitLabel(a), unitLabel(b));
      }
      return naturalCompare(unitLabel(a), unitLabel(b)) * sort.dir;
    });
  }, [units, statusFilter, sectionFilter, sort, stateSnapshot, query]);

  const sections = useMemo(
    () => [...new Set(units.map(sectionOf).filter((x): x is string => x !== null))].sort(naturalCompare),
    [units]
  );

  const sortHeader = (key: SortKey, label: string) => (
    <button
      type="button"
      className={`sort-btn ${sort.key === key ? "active" : ""}`}
      onClick={() => toggleSort(key)}
      aria-label={`Rikiuoti pagal: ${label}`}
    >
      {label}
      {sort.key === key ? sort.dir === 1 ? <SortUpIcon /> : <SortDownIcon /> : <SortIcon />}
    </button>
  );

  const counts = { ok: 0, pending: 0, empty: 0 } as Record<ReadingState, number>;
  for (const u of units) counts[rowState(u)]++;
  const pct = units.length === 0 ? 0 : Math.round((counts.ok / units.length) * 100);
  // How many units have each meter filled in, prefilled guesses excluded.
  const perField = FIELDS.map((f) => {
    const relevant = f.key === "electricity" ? units.filter((u) => u.trackElectricity) : units;
    const filled = relevant.filter((u) => u[f.key].trim() !== "" && !u.prefilled[f.key]).length;
    return { ...f, filled, total: relevant.length };
  });

  const notice = locked
    ? isAdmin
      ? unlocked
        ? "Užrakintas mėnuo atrakintas redagavimui. Pakeitimai išsaugomi automatiškai ir pažymimi žurnale."
        : "Mėnuo užrakintas. Norėdami taisyti, įjunkite „Leisti redaguoti“."
      : "Mėnuo užrakintas: rodmenų keisti nebegalima."
    : "Pakeitimai išsaugomi automatiškai. Pilki skaičiai — paskutiniai žinomi parodymai: neįvedus laikoma, kad rodmuo nepasikeitė.";

  const isLocked = (y: number, m: number) => y * 12 + m < reporting.year * 12 + reporting.month;

  return (
    <>
    <div className="metrics">
      <div className="metric">
        <div className="label">Užpildyta</div>
        <strong style={{ color: "#248256" }}>
          {counts.ok} / {units.length}
        </strong>
        <div className="muted">
          Nepilnai: {counts.pending} · Neužpildyta: {counts.empty}
        </div>
      </div>
      <div className="metric">
        <div className="label">Užpildymo progresas · {MONTHS_LT[month - 1].toLowerCase()} {year}</div>
        <strong>{pct}%</strong>
        <div className="progress">
          <div style={{ width: `${pct}%` }} />
        </div>
      </div>
      <div className="metric">
        <div className="label">Pagal skaitiklius</div>
        <div className="meter-stats">
          {perField.map((f) => (
            <div key={f.key} className="meter-stat">
              <span>
                <span style={{ color: f.color }}>●</span> {f.label}
              </span>
              <span className="meter-stat-bar">
                <span style={{ width: `${f.total ? (f.filled / f.total) * 100 : 0}%`, background: f.color }} />
              </span>
              <span className="meter-stat-num">
                {f.filled} / {f.total}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>

    <div className="panel">
      <div className="panel-title">
        <h3>Mėnesio rodmenys</h3>
        <span className="muted" style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
          {locked && <span className="pill empty">Užrakinta</span>}
          {locked && isAdmin && (
            <label className="lock-toggle">
              <input
                type="checkbox"
                role="switch"
                checked={unlocked}
                onChange={(e) => setUnlocked(e.target.checked)}
              />
              <span className="lock-toggle-track" aria-hidden />
              <span>Leisti redaguoti</span>
            </label>
          )}
        </span>
      </div>

      <div className="filters">
        <div className="field">
          <label>Laikotarpis</label>
          <MonthWheelPicker
            year={year}
            month={month}
            years={years}
            isLocked={isLocked}
            onChange={(y, m) => navigate({ year: String(y), month: String(m) })}
          />
        </div>
        <div className="field">
          <label htmlFor="readings-search">Paieška</label>
          <input
            id="readings-search"
            type="search"
            placeholder="Buto nr."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        {sections.length > 0 && (
          <div className="field">
            <label htmlFor="korpusas">Korpusas</label>
            <select id="korpusas" value={sectionFilter} onChange={(e) => navigate({ korpusas: e.target.value })}>
              <option value="all">Visi korpusai</option>
              {sections.map((k) => (
                <option key={k} value={k}>
                  {k} korpusas
                </option>
              ))}
            </select>
          </div>
        )}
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
        <table className="units-cards readings-cards">
          <thead>
            <tr>
              <th aria-sort={sort.key === "projectNumber" ? (sort.dir === 1 ? "ascending" : "descending") : undefined}>
                {sortHeader("projectNumber", "Projektinis nr.")}
              </th>
              {FIELDS.map((f) => (
                <th key={f.key}>
                  <span style={{ color: f.color }}>●</span> {f.label}
                  <br />
                  <span className="muted">{f.unit}</span>
                </th>
              ))}
              <th aria-sort={sort.key === "state" ? (sort.dir === 1 ? "ascending" : "descending") : undefined}>
                {sortHeader("state", "Būsena")}
              </th>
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
                const nightProblem = u.electricityTwoZone ? fieldProblem(u, "electricityNight") : null;
                // Red while a value is invalid or the last save failed.
                const hasError =
                  FIELDS.some((f) => fieldProblem(u, f.key) !== null) ||
                  nightProblem !== null ||
                  status?.state === "error";
                return (
                  <tr
                    key={u.id}
                    className={`${hasError ? "row-error" : `row-${state}`} clickable-row`}
                    onClick={(e) => {
                      // Anywhere on the row opens the unit, except the fields and buttons in it.
                      if (!(e.target as HTMLElement).closest("input, button, a, select, textarea, label")) setOpenUnitId(u.id);
                    }}
                  >
                    <td>
                      <button
                        type="button"
                        className="unit-link"
                        onClick={() => setOpenUnitId(u.id)}
                        title="Rodmenys ir suvartojimas"
                      >
                        {unitLabel(u)}
                      </button>
                      <div className="muted">{u.meterOfLabel ? `${u.meterOfLabel} skaitliukai` : `${u.area.toFixed(1)} m²`}</div>
                      {u.meterNote && <div className="muted">{u.meterNote}</div>}
                    </td>
                    {FIELDS.map((f) => {
                      const untracked = f.key === "electricity" && !u.trackElectricity;
                      const prefilled = Boolean(u.prefilled[f.key]);
                      const legacy = f.key === "electricity" && u.legacy;
                      const problem = fieldProblem(u, f.key);
                      // Heat billed by the Miesto gijos invoice: its kWh, nothing to type.
                      if (f.key === "heating" && u.heatInvoiceKwh != null && (u.heating === "" || u.prefilled.heating)) {
                        return (
                          <td key={f.key} className="reading-cell">
                            <span className="heat-invoice" title="Suvartota pagal Miesto gijų sąskaitą (rodmenų „nuo–iki“ jie nepateikia)">
                              {u.heatInvoiceKwh.toLocaleString("lt-LT", { maximumFractionDigits: 3 })}
                              <span className="muted"> kWh · Miesto gijos</span>
                            </span>
                          </td>
                        );
                      }
                      return (
                        <td key={f.key} className="reading-cell">
                          <span className={f.key === "electricity" && u.electricityTwoZone ? "zone-wrap" : "zone-plain"} data-zone="☀" title={f.key === "electricity" && u.electricityTwoZone ? "Dieninis tarifas" : undefined}>
                          <input
                            aria-label={`Butas ${u.number}, ${f.label}`}
                            aria-invalid={problem ? true : undefined}
                            className={`reading${prefilled ? " prefilled" : ""}${legacy ? " legacy" : ""}${problem ? " invalid" : ""}`}
                            type="number"
                            min={0}
                            step="any"
                            value={u[f.key]}
                            placeholder={untracked ? "nesekama" : "–"}
                            title={
                              untracked
                                ? "Elektra šiam butui nesekama"
                                : legacy
                                  ? "Senas įrašas iš Google Sheets: mėnesio suvartojimas, ne skaitliuko parodymas"
                                  : prefilled
                                    ? "Praeito mėnesio parodymas — pakoreguokite"
                                    : undefined
                            }
                            disabled={!canEdit || untracked}
                            onFocus={(e) => {
                              if (prefilled) e.currentTarget.select();
                            }}
                            onMouseUp={(e) => {
                              // Keep the select-all from focus so typing replaces the suggestion.
                              if (prefilled) e.preventDefault();
                            }}
                            onChange={(e) => {
                              // Spinner arrows, arrow keys and the wheel step a number input
                              // without typing (no inputType). On a grey suggestion the first
                              // such step accepts the suggestion itself instead of ±1.
                              const typed = Boolean((e.nativeEvent as InputEvent).inputType);
                              setField(u.id, f.key, prefilled && !typed ? u[f.key] : e.target.value);
                            }}
                            onBlur={() => flush(u.id)}
                          />
                          {problem && <div className="field-error" role="alert">{problem.message}</div>}
                          </span>
                          {f.key === "electricity" && u.electricityTwoZone && (
                            <span className="zone-wrap" data-zone="☾" title="Naktinis tarifas">
                              <input
                                aria-label={`Butas ${u.number}, elektra naktinis tarifas`}
                                aria-invalid={nightProblem ? true : undefined}
                                className={`reading reading-night${u.prefilled.electricityNight ? " prefilled" : ""}${nightProblem ? " invalid" : ""}`}
                                type="number"
                                min={0}
                                step="any"
                                value={u.electricityNight}
                                placeholder={untracked ? "nesekama" : "–"}
                                title={u.prefilled.electricityNight ? "Praeito mėnesio naktinio tarifo parodymas — pakoreguokite" : "Naktinis tarifas"}
                                disabled={!canEdit || untracked}
                                onFocus={(e) => {
                                  if (u.prefilled.electricityNight) e.currentTarget.select();
                                }}
                                onMouseUp={(e) => {
                                  if (u.prefilled.electricityNight) e.preventDefault();
                                }}
                                onChange={(e) => {
                                  const typed = Boolean((e.nativeEvent as InputEvent).inputType);
                                  setField(u.id, "electricityNight", u.prefilled.electricityNight && !typed ? u.electricityNight : e.target.value);
                                }}
                                onBlur={() => flush(u.id)}
                              />
                              {nightProblem && <div className="field-error" role="alert">{nightProblem.message}</div>}
                            </span>
                          )}
                        </td>
                      );
                    })}
                    <td>
                      <span className={`pill reading-pill ${hasError ? "error" : STATE_CLASS[state]}`}>
                        {hasError ? "Klaida" : STATE_LABEL[state]}
                      </span>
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
        Užpildyta {counts.ok} / {units.length} ({pct}%)
      </div>
    </div>

    {openUnit && (
      <UnitReadingsDialog unit={openUnit} year={year} month={month} onClose={() => setOpenUnitId(null)} />
    )}
    </>
  );
}
