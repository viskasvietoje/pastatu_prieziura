"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { saveReadingsAction, type ReadingRowInput } from "@/lib/actions/reading-actions";
import { MONTHS_LT, readingState, type ReadingState } from "@/lib/readings";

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
};

type FieldKey = "coldWater" | "hotWater" | "heating" | "electricity";

const FIELDS: Array<{ key: FieldKey; label: string; unit: string; color: string }> = [
  { key: "coldWater", label: "Šaltas vanduo", unit: "m³", color: "#3978f5" },
  { key: "hotWater", label: "Karštas vanduo", unit: "m³", color: "#e87a58" },
  { key: "heating", label: "Šildymas", unit: "kWh", color: "#e8a52a" },
  { key: "electricity", label: "Elektra", unit: "kWh", color: "#8075ce" },
];

const rowState = (row: UnitRow): ReadingState => readingState(row, row.trackElectricity);

const STATE_LABEL: Record<ReadingState, string> = {
  ok: "Užpildyta",
  pending: "Nepilna",
  empty: "Neužpildyta",
};
const STATE_CLASS: Record<ReadingState, string> = { ok: "ok", pending: "pending", empty: "empty" };

export function ReadingsGrid({
  buildingId,
  year,
  month,
  statusFilter,
  initialUnits,
  canEdit,
}: {
  buildingId: string;
  year: number;
  month: number;
  statusFilter: string;
  initialUnits: UnitRow[];
  canEdit: boolean;
}) {
  const router = useRouter();
  const [units, setUnits] = useState(initialUnits);
  const [dirty, setDirty] = useState(false);
  const [notice, setNotice] = useState<{ text: string; kind?: "error" | "success" }>({
    text: `Rodoma ${initialUnits.length} patalpų`,
  });
  const [pending, setPending] = useState(false);

  function setField(unitId: string, field: FieldKey, value: string) {
    setUnits((prev) =>
      prev.map((u) => (u.id === unitId ? { ...u, [field]: value } : u))
    );
    setDirty(true);
    setNotice({ text: "Yra neišsaugotų pakeitimų" });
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

  async function handleSave() {
    setPending(true);
    const rows: ReadingRowInput[] = units.map((u) => ({
      unitId: u.id,
      coldWater: u.coldWater,
      hotWater: u.hotWater,
      heating: u.heating,
      electricity: u.electricity,
    }));

    const invalid = units.some((u) =>
      [u.coldWater, u.hotWater, u.heating, u.electricity].some((v) => {
        if (v.trim() === "") return false;
        const n = Number(v);
        return !Number.isFinite(n) || n < 0;
      })
    );
    if (invalid) {
      setNotice({ text: "Rodmenys turi būti neneigiami skaičiai.", kind: "error" });
      setPending(false);
      return;
    }

    const result = await saveReadingsAction(buildingId, year, month, rows);
    setPending(false);
    if (result.error) {
      setNotice({ text: result.error, kind: "error" });
      return;
    }
    setDirty(false);
    setNotice({ text: "✓ Rodmenys išsaugoti", kind: "success" });
  }

  return (
    <div className="panel">
      <div className="panel-title">
        <h3>Mėnesio rodmenys</h3>
        <span className="muted">
          {year} m. · {MONTHS_LT[month - 1]}
        </span>
      </div>

      <div className="filters">
        <div className="field">
          <label htmlFor="year">Metai</label>
          <select
            id="year"
            value={year}
            onChange={(e) => navigate({ year: e.target.value })}
          >
            {[year + 1, year, year - 1, year - 2].map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="month">Mėnuo</label>
          <select
            id="month"
            value={month}
            onChange={(e) => navigate({ month: e.target.value })}
          >
            {MONTHS_LT.map((m, i) => (
              <option key={m} value={i + 1}>
                {m}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="status">Būsena</label>
          <select
            id="status"
            value={statusFilter}
            onChange={(e) => navigate({ status: e.target.value })}
          >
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
                return (
                  <tr key={u.id}>
                    <td>
                      <strong>{u.projectNumber ?? u.number}</strong>
                      <div className="muted">{u.area.toFixed(1)} m²</div>
                    </td>
                    {FIELDS.map((f) => {
                      const untracked = f.key === "electricity" && !u.trackElectricity;
                      return (
                        <td key={f.key}>
                          <input
                            aria-label={`Butas ${u.number}, ${f.label}`}
                            className="reading"
                            type="number"
                            min={0}
                            step="any"
                            value={u[f.key]}
                            placeholder={untracked ? "nesekama" : "–"}
                            title={untracked ? "Elektra šiam butui nesekama" : undefined}
                            disabled={!canEdit || untracked}
                            onChange={(e) => setField(u.id, f.key, e.target.value)}
                          />
                        </td>
                      );
                    })}
                    <td>
                      <span className={`pill ${STATE_CLASS[state]}`}>{STATE_LABEL[state]}</span>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div className="foot">
        <span className={`notice ${notice.kind ?? ""}`} role="status">
          {notice.text}
        </span>
        {canEdit && (
          <button className="btn primary" type="button" onClick={handleSave} disabled={pending || !dirty}>
            {pending ? "Saugoma…" : "Išsaugoti rodmenis"}
          </button>
        )}
      </div>

      <div className="bottom-note">
        Užpildyta {completedCount} / {units.length} ({pct}%) · Įveskite mėnesio skaitiklių rodmenis į atitinkamus laukelius.
      </div>
    </div>
  );
}
