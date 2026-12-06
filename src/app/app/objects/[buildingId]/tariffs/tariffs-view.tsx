"use client";

import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CloseIcon, EditIcon } from "@/components/icons";
import { MONTHS_LT } from "@/lib/readings";
import { electricityExplain, electricityPriceMicro, type ElectricityInputs } from "@/lib/tariffs/electricity";
import { commonElectricityExplain, commonElectricityMicro, type CommonElectricityInputs } from "@/lib/tariffs/common-electricity";
import { commonHeatingExplain, commonHeatingMicro, type CommonHeatingInputs } from "@/lib/tariffs/common-heating";
import { saveServicePriceAction, saveTariffMonthAction } from "@/lib/actions/tariff-actions";

/** One line of the company's invoices, in order: a fixed price or the month's tariff column. */
export type ServicePrice = {
  id: string;
  name: string;
  unitLabel: string;
  basis: "CONSUMPTION" | "AREA" | "MONTHLY";
  scope: "UNIT_LINE" | "ELECTRICITY" | "ALL";
  priceMicro: number | null;
  tariffColumn: string | null;
};
const SCOPE: Record<ServicePrice["scope"], string> = {
  UNIT_LINE: "butams, kuriems ši paslauga nustatyta",
  ELECTRICITY: "butams, kuriems rašoma elektra",
  ALL: "visiems",
};
const BASIS: Record<ServicePrice["basis"], string> = {
  CONSUMPTION: "pagal suvartojimą",
  AREA: "pagal plotą",
  MONTHLY: "kas mėnesį",
};

export type TariffRow = {
  year: number;
  month: number;
  heatingMicro: number | null;
  hotWaterMicro: number | null;
  coldWaterMicro: number | null;
  meterFeeMicro: number | null;
  electricityMicro: number | null;
  commonElectricityMicro: number | null;
  common: CommonElectricityInputs;
  commonHeatingMicro: number | null;
  heating: CommonHeatingInputs;
  note: string | null;
  electricity: ElectricityInputs | null;
  preliminary: boolean;
};

type Field =
  | "heatingMicro"
  | "hotWaterMicro"
  | "coldWaterMicro"
  | "meterFeeMicro"
  | "electricityMicro"
  | "commonElectricityMicro"
  | "commonHeatingMicro";
const COLUMNS: Array<{ key: Field; label: string; unit: string; digits: number; source: string }> = [
  { key: "heatingMicro", label: "Šildymas", unit: "€/kWh", digits: 4, source: "Miesto gijos" },
  { key: "hotWaterMicro", label: "Karštas vanduo", unit: "€/m³", digits: 2, source: "Miesto gijos" },
  { key: "coldWaterMicro", label: "Šaltas vanduo", unit: "€/m³", digits: 2, source: "Vilniaus vandenys" },
  { key: "meterFeeMicro", label: "Skaitiklio mokestis", unit: "€/mėn.", digits: 2, source: "Vilniaus vandenys" },
  { key: "electricityMicro", label: "Elektra", unit: "€/kWh", digits: 3, source: "ESO ir Enefit sąskaitos (Tiekėjai)" },
  {
    key: "commonElectricityMicro",
    label: "Bendra elektra",
    unit: "€/m²",
    digits: 4,
    source:
      "Nuo 2026-11: ((visi kWh − butų kWh) × to mėnesio elektros kaina + laiptinių ir parkingo galios dedamoji) ÷ objekto plotas. " +
      "Iki 2026-10 – pagal lapą: bendros kWh × praėjusio mėnesio kaina ÷ plotas.",
  },
  {
    key: "commonHeatingMicro",
    label: "Bendras šildymas",
    unit: "€/m²",
    digits: 4,
    source: "(Miesto gijų sąskaita be PVM − butų sąskaitų „Šildymas“ suma) ÷ objekto plotas",
  },
];

/** What the bills, meters or invoices give for the cell (value null: not yet), and how. */
function computedOf(r: TariffRow, key: Field): { value: number | null; explain: string; digits: number } | null {
  if (key === "electricityMicro" && r.electricity) {
    const v = electricityPriceMicro(r.electricity);
    return v === null ? null : { value: v, explain: `Iš sąskaitų: ${electricityExplain(r.electricity)}`, digits: 3 };
  }
  if (key === "commonElectricityMicro") {
    const v = commonElectricityMicro(r.common);
    return v === null ? null : { value: v, explain: commonElectricityExplain(r.common), digits: 4 };
  }
  if (key === "commonHeatingMicro") return { value: commonHeatingMicro(r.heating), explain: commonHeatingExplain(r.heating), digits: 4 };
  return null;
}

const fmt = (micro: number | null, digits: number) =>
  micro === null ? null : (micro / 1_000_000).toLocaleString("lt-LT", { minimumFractionDigits: digits, maximumFractionDigits: 6 });
/** A worked-out value, shown to its column's digits. */
const fmtCalc = (micro: number, digits: number) =>
  (micro / 1_000_000).toLocaleString("lt-LT", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const label = (r: { year: number; month: number }) => `${MONTHS_LT[r.month - 1]} ${r.year}`;

export function TariffsView({
  buildingId,
  companies,
  companyId,
  columns,
  services,
  rows,
  canEdit,
}: {
  buildingId: string;
  companies: Array<{ id: string; name: string }>;
  companyId: string | null;
  /** The company's monthly tariff columns; null — all. */
  columns: string[] | null;
  services: ServicePrice[];
  rows: TariffRow[];
  canEdit: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<TariffRow | null>(null);
  const [editingPrice, setEditingPrice] = useState<ServicePrice | null>(null);
  const shown = columns ? COLUMNS.filter((c) => columns.includes(c.key)) : COLUMNS;
  const missingElectricity = shown.some((c) => c.key === "electricityMicro")
    ? rows.filter((r) => !r.preliminary && r.electricityMicro === null).length
    : 0;
  const columnLabel = (key: string | null) => COLUMNS.find((c) => c.key === key);



  return (
    <>
    {companies.length > 1 && (
      <div className="finance-toolbar">
        <div className="company-switch">
          <label htmlFor="tariff-company">Sąskaitas išrašo</label>
          <select
            id="tariff-company"
            value={companyId ?? ""}
            onChange={(e) => router.push(e.target.value === companies[0]?.id ? "?" : `?company=${encodeURIComponent(e.target.value)}`, { scroll: false })}
          >
            {companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <span />
      </div>
    )}
    {services.length > 0 && (
      <div className="panel">
        <div className="panel-title">
          <h3>Sąskaitos eilutės</h3>
          <span className="muted">Tokia tvarka eilutės rašomos sąskaitoje</span>
        </div>
        <div className="scroll">
          <table className="tariffs-table service-prices">
            <thead>
              <tr>
                <th>#</th>
                <th>Eilutė</th>
                <th>Kam taikoma</th>
                <th className="num">Kaina</th>
                {canEdit && <th aria-label="Veiksmai" />}
              </tr>
            </thead>
            <tbody>
              {services.map((sv, i) => {
                const col = columnLabel(sv.tariffColumn);
                return (
                  <tr key={sv.id}>
                    <td className="muted">{i + 1}</td>
                    <td>
                      <strong>{sv.name}</strong>
                      <div className="muted small-note">
                        {BASIS[sv.basis]}, {sv.unitLabel}
                      </div>
                    </td>
                    <td className="muted">{SCOPE[sv.scope]}</td>
                    <td className="num">
                      {sv.priceMicro !== null ? (
                        <>
                          <strong>{fmt(sv.priceMicro, 2)} €</strong>
                          <div className="muted small-note">fiksuota, {sv.basis === "AREA" ? "€/m²" : sv.basis === "MONTHLY" ? "€/mėn." : `€/${sv.unitLabel}`}</div>
                        </>
                      ) : (
                        <span className="muted">{col ? `mėnesio tarifas „${col.label}“` : "pagal buto nustatymus"}</span>
                      )}
                    </td>
                    {canEdit && (
                      <td>
                        {sv.priceMicro !== null && (
                          <div className="tariff-actions">
                            <button type="button" className="btn small" onClick={() => setEditingPrice(sv)} aria-label={`Keisti kainą: ${sv.name}`}>
                              <EditIcon />
                            </button>
                          </div>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    )}
    {shown.length > 0 && (
    <div className="panel">
      <div className="panel-title">
        <div>
          <h3>Tarifai pagal mėnesius</h3>
        </div>
      </div>
      {missingElectricity > 0 && (
        <div className="tariff-messages">
          {missingElectricity > 0 && <div className="notice">Elektros kaina nenustatyta {missingElectricity} mėn.</div>}
        </div>
      )}
      <div className="scroll">
        <table className="tariffs-table">
          <thead>
            <tr>
              <th>Mėnuo</th>
              {shown.map((c) => (
                <th key={c.key} className="num" title={c.source}>
                  {c.label}
                  <div className="th-unit">{c.unit}</div>
                </th>
              ))}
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
                  {shown.map((c) => {
                    // A stored tariff is what was billed: shown as it is. An empty one shows what would be worked out.
                    const v = fmt(r[c.key], c.digits);
                    const calc = v === null ? computedOf(r, c.key) : null;
                    return (
                      <td
                        key={c.key}
                        className={`num${v === null && calc?.value == null && !r.preliminary ? " tariff-missing" : ""}`}
                        title={calc?.explain}
                      >
                        {v ??
                          (calc?.value != null ? (
                            <span className="muted">{fmtCalc(calc.value, calc.digits)}</span>
                          ) : (
                            <span className="muted">—</span>
                          ))}
                      </td>
                    );
                  })}
                  {canEdit && (
                    <td>
                      <div className="tariff-actions">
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
      {editing && <EditDialog buildingId={buildingId} row={editing} columns={shown} onClose={() => setEditing(null)} />}
    </div>
    )}
    {editingPrice && <PriceDialog buildingId={buildingId} service={editingPrice} onClose={() => setEditingPrice(null)} />}
    </>
  );
}

function PriceDialog({ buildingId, service, onClose }: { buildingId: string; service: ServicePrice; onClose: () => void }) {
  const [state, action, pending] = useActionState(saveServicePriceAction.bind(null, buildingId, service.id), {});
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
          <h3>{service.name}</h3>
          <button type="button" className="link-btn" onClick={onClose} aria-label="Uždaryti">
            <CloseIcon />
          </button>
        </div>
        <form action={action}>
          <div className="field-grid-2">
            <div className="field">
              <label htmlFor="sp-name">Pavadinimas sąskaitoje</label>
              <input id="sp-name" name="name" defaultValue={service.name} />
            </div>
            <div className="field">
              <label htmlFor="sp-price">Kaina, {service.basis === "AREA" ? "€/m²" : service.basis === "MONTHLY" ? "€/mėn." : `€/${service.unitLabel}`}</label>
              <input id="sp-price" name="price" inputMode="decimal" defaultValue={service.priceMicro === null ? "" : String(service.priceMicro / 1_000_000).replace(".", ",")} />
            </div>
          </div>
          <p className="muted small-note" style={{ marginTop: 10 }}>
            Nauja kaina taikoma nuo šiol išrašomoms sąskaitoms; jau išrašytos nesikeičia.
          </p>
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

function EditDialog({
  buildingId,
  row,
  columns,
  onClose,
}: {
  buildingId: string;
  row: TariffRow;
  columns: typeof COLUMNS;
  onClose: () => void;
}) {
  const [state, action, pending] = useActionState(saveTariffMonthAction.bind(null, buildingId, row.year, row.month), {});
  const common = computedOf(row, "commonElectricityMicro");
  const heating = computedOf(row, "commonHeatingMicro");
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
            {columns.map((c) => (
                <div className="field" key={c.key}>
                  <label htmlFor={c.key}>
                    {c.label}, {c.unit}
                  </label>
                  <input
                    id={c.key}
                    name={c.key}
                    inputMode="decimal"
                    defaultValue={row[c.key] === null ? "" : String(row[c.key]! / 1_000_000).replace(".", ",")}
                    placeholder={
                      c.key === "commonElectricityMicro" && common?.value != null
                        ? `apskaičiuota ${fmtCalc(common.value, 4)}`
                        : c.key === "commonHeatingMicro" && heating?.value != null
                          ? `apskaičiuota ${fmtCalc(heating.value, 4)}`
                          : "nenustatyta"
                    }
                  />
                </div>
            ))}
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
