"use client";

import { useEffect, useMemo, useState } from "react";
import { EditIcon, SortIcon, SortUpIcon, SortDownIcon } from "@/components/icons";
import { EditUnitForm } from "./edit-unit-form";
import { invoicingLabel } from "@/lib/unit-invoicing";
import type { OccupantRow } from "./occupants-section";

export type UnitRow = {
  id: string;
  /** Extra meters of this (merged) unit. */
  meterOfLabel?: string | null;
  number: string;
  projectNumber: string | null;
  floor: number;
  area: number;
  type: "RESIDENTIAL" | "COMMERCIAL";
  occupancyStatus: "VACANT" | "RENTED" | "SOLD";
  ownerName: string | null;
  ownerType: "INDIVIDUAL" | "COMPANY";
  ownerCompanyCode: string | null;
  ownerVatCode: string | null;
  /** ESO objekto nr. */
  objectNumber: string | null;
  meterNumber: string | null;
  trackElectricity: boolean;
  /** „Rašoma sąskaita“: the unit gets a monthly invoice. */
  issueInvoice: boolean;
  invoiceFromYear: number | null;
  invoiceFromMonth: number | null;
  invoiceToYear: number | null;
  invoiceToMonth: number | null;
  registryNumber: string | null;
  uniqueNumber: string | null;
  invoiceEmail: string | null;
  /** Copies (BCC) of the unit's invoices. */
  bccEmails?: string[];
  /** Copies sent with one company's invoices only: { e-mail: companyId }. */
  bccCompanies?: unknown;
  occupants: OccupantRow[];
  /** Monthly rent without VAT (rent terms of the rent-invoicing company), if set. */
  rentAmountMilli?: number | null;
  /** Services the unit has in its settings (BillingService). */
  services?: string[];
  /** The unit's own price of „Administravimo paslaugos“ (micro-EUR per m²). */
  adminPriceMicro?: number | null;
  /** Companies ticked to write the unit's utilities invoice (empty — the usual ones). */
  invoiceCompanyIds?: string[];
};

/** A company line a unit can be ticked for (scope UNIT_LINE, not metered). */
/**
 * A company line a unit can be ticked for. `commercial`: only in the catalogue of a
 * company writing for ticked units (UAB E47 premises): shown for commercial units.
 * `unitPrice`: priced per unit (Administravimo kaina, €/m²).
 */
export type OptionalService = { service: string; name: string; commercial?: boolean; unitPrice?: boolean };

/** A company that can write utilities invoices here; `usual` ones write for units with nothing ticked. */
export type InvoiceCompany = { id: string; name: string; usual: boolean };

const TYPE_LABEL: Record<UnitRow["type"], string> = {
  RESIDENTIAL: "Gyvenamoji",
  COMMERCIAL: "Komercinė",
};

const STATUS_LABEL: Record<UnitRow["occupancyStatus"], string> = {
  VACANT: "Laisvas",
  RENTED: "Nuoma",
  SOLD: "Parduotas",
};

const STATUS_PILL: Record<UnitRow["occupancyStatus"], string> = {
  VACANT: "status-vacant",
  RENTED: "status-rented",
  SOLD: "status-sold",
};

const ROW_CLASS: Record<UnitRow["occupancyStatus"], string> = {
  VACANT: "",
  RENTED: "row-rented",
  SOLD: "row-sold",
};

type SortKey = "number" | "projectNumber" | "type" | "floor" | "area" | "meterNumber" | "occupancyStatus" | "ownerName";

const COLUMNS: { key: SortKey; label: string }[] = [
  { key: "projectNumber", label: "Projektinis nr." },
  { key: "number", label: "Adresas" },
  { key: "type", label: "Tipas" },
  { key: "floor", label: "Aukštas" },
  { key: "area", label: "Plotas" },
  { key: "meterNumber", label: "Objekto / skaitliuko nr." },
  { key: "occupancyStatus", label: "Būsena" },
  { key: "ownerName", label: "Savininkas" },
];

function sortValue(u: UnitRow, key: SortKey): string | number | null {
  switch (key) {
    case "type":
      return TYPE_LABEL[u.type];
    case "occupancyStatus":
      return STATUS_LABEL[u.occupancyStatus];
    case "meterNumber":
      return u.objectNumber ?? u.meterNumber;
    default:
      return u[key];
  }
}

function compare(a: string | number | null, b: string | number | null, dir: 1 | -1): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === "number" && typeof b === "number") return (a - b) * dir;
  return String(a).localeCompare(String(b), "lt", { numeric: true, sensitivity: "base" }) * dir;
}

export function UnitsTable({
  units,
  buildingId,
  canManageUnits,
  rentEnabled = false,
  optionalServices = [],
  invoiceCompanies = [],
}: {
  units: UnitRow[];
  buildingId: string;
  canManageUnits: boolean;
  rentEnabled?: boolean;
  optionalServices?: OptionalService[];
  invoiceCompanies?: InvoiceCompany[];
}) {
  const [sortKey, setSortKey] = useState<SortKey>("projectNumber");
  const [sortDir, setSortDir] = useState<1 | -1>(1);
  // Keep only the id so the dialog shows fresh data after a refresh.
  const [editingId, setEditingId] = useState<string | null>(null);
  const editingUnit = units.find((u) => u.id === editingId) ?? null;

  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<"all" | UnitRow["occupancyStatus"]>("all");
  // „Nerodyti laisvų“ is remembered in this browser.
  const [hideVacant, setHideVacant] = useState(false);
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read once after mount (not on the server)
      setHideVacant(localStorage.getItem("units.hideVacant") === "1");
    } catch {}
  }, []);
  function toggleHideVacant(v: boolean) {
    setHideVacant(v);
    try {
      localStorage.setItem("units.hideVacant", v ? "1" : "0");
    } catch {}
  }
  const sorted = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/[\s-]+/g, "");
    const norm = (v: string | null | undefined) => v?.toLowerCase().replace(/[\s-]+/g, "") ?? "";
    return units
      .filter((u) => !q || [u.number, u.projectNumber, u.ownerName, u.objectNumber, u.meterNumber].some((v) => norm(v).includes(q)))
      .filter((u) => (status === "all" || u.occupancyStatus === status) && !(hideVacant && status !== "VACANT" && u.occupancyStatus === "VACANT"))
      .sort((a, b) => compare(sortValue(a, sortKey), sortValue(b, sortKey), sortDir));
  }, [units, sortKey, sortDir, query, status, hideVacant]);

  function toggleSort(key: SortKey) {
    if (key === sortKey) {
      setSortDir((d) => (d === 1 ? -1 : 1));
    } else {
      setSortKey(key);
      setSortDir(1);
    }
  }

  return (
    <>
      <div className="filters">
        <div className="field">
          <label htmlFor="units-search">Paieška</label>
          <input
            id="units-search"
            type="search"
            placeholder="Buto nr., savininkas arba skaitliukas"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="units-status">Būsena</label>
          <select id="units-status" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            <option value="all">Visos</option>
            <option value="RENTED">{STATUS_LABEL.RENTED}</option>
            <option value="SOLD">{STATUS_LABEL.SOLD}</option>
            <option value="VACANT">{STATUS_LABEL.VACANT}</option>
          </select>
        </div>
        <label className="check-inline">
          <input type="checkbox" checked={hideVacant} onChange={(e) => toggleHideVacant(e.target.checked)} />
          Nerodyti laisvų
        </label>
        <span className="muted small-note" style={{ alignSelf: "flex-end", paddingBottom: 10 }}>
          Rodoma {sorted.length} iš {units.length}
        </span>
      </div>
      <div className="scroll">
        <table className="units-cards">
          <thead>
            <tr>
              {COLUMNS.map((col) => (
                <th key={col.key}>
                  <button
                    type="button"
                    className={`sort-btn ${sortKey === col.key ? "active" : ""}`}
                    onClick={() => toggleSort(col.key)}
                  >
                    {col.label}
                    {sortKey === col.key ? (
                      sortDir === 1 ? <SortUpIcon /> : <SortDownIcon />
                    ) : (
                      <SortIcon />
                    )}
                  </button>
                </th>
              ))}
              {canManageUnits && <th></th>}
            </tr>
          </thead>
          <tbody>
            {sorted.map((u) => (
              <tr
                key={u.id}
                className={`${ROW_CLASS[u.occupancyStatus]}${canManageUnits ? " clickable-row" : ""}`}
                onClick={canManageUnits ? () => setEditingId(u.id) : undefined}
              >
                <td>{u.projectNumber ?? <span className="muted">—</span>}</td>
                <td>
                  <strong>{u.number}</strong>
                  {u.meterOfLabel && <div className="muted">{u.meterOfLabel} skaitliukai</div>}
                </td>
                <td>{TYPE_LABEL[u.type]}</td>
                <td>{u.floor}</td>
                <td>{u.area.toFixed(1)} m²</td>
                <td>
                  {u.objectNumber ?? (u.meterNumber ? null : <span className="muted">—</span>)}
                  {u.meterNumber && <div className={u.objectNumber ? "muted" : undefined}>{u.meterNumber}</div>}
                  {!u.trackElectricity && <div className="muted">nesekama</div>}
                </td>
                <td>
                  <span className={`pill ${STATUS_PILL[u.occupancyStatus]}`}>
                    {STATUS_LABEL[u.occupancyStatus]}
                  </span>
                  {invoicingLabel(u) && <div className="muted">{invoicingLabel(u)}</div>}
                </td>
                <td>{u.ownerName ?? <span className="muted">—</span>}</td>
                {canManageUnits && (
                  <td>
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => setEditingId(u.id)}
                      aria-label={`Redaguoti patalpą ${u.number}`}
                    >
                      <EditIcon />
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editingUnit && (
        <EditUnitForm unit={editingUnit} buildingId={buildingId} rentEnabled={rentEnabled} optionalServices={optionalServices} invoiceCompanies={invoiceCompanies} onClose={() => setEditingId(null)} />
      )}
    </>
  );
}
