"use client";

import { tabFill } from "@/lib/tab-fill";
import { CompanyTabs } from "@/components/company-tabs";
import { useActionState, useEffect, useState, useTransition } from "react";
import { MonthPicker, monthLabel } from "@/components/month-picker";
import { CloseIcon, EditIcon, PlusIcon, TrashIcon } from "@/components/icons";
import { MONTHS_LT } from "@/lib/readings";
import { electricityExplain, electricityPriceMicro, type ElectricityInputs } from "@/lib/tariffs/electricity";
import { commonElectricityExplain, commonElectricityMicro, type CommonElectricityInputs } from "@/lib/tariffs/common-electricity";
import { commonHeatingExplain, commonHeatingMicro, type CommonHeatingInputs } from "@/lib/tariffs/common-heating";
import { heatingExplain, heatingPriceMicro, type HeatingInputs } from "@/lib/tariffs/heating";
import { addExtraChargeAction, deleteExtraChargeAction, refreshExternalPricesAction, saveServicePriceAction, saveTariffMonthAction } from "@/lib/actions/tariff-actions";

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
/** Who gets the line, shortly; the usual case (unit has the service) says nothing. */
const SCOPE: Record<ServicePrice["scope"], string | null> = {
  UNIT_LINE: null,
  ELECTRICITY: "butams su elektra",
  ALL: "visiems butams",
};
const priceUnit = (sv: { basis: ServicePrice["basis"]; unitLabel: string }) =>
  sv.basis === "AREA" ? "€/m²" : sv.basis === "MONTHLY" ? "€/mėn." : `€/${sv.unitLabel}`;

/** An extra line for some months (Tarifai → „+“). */
export type ExtraLine = {
  id: string;
  name: string;
  basis: "AREA" | "MONTHLY";
  priceMicro: number;
  target: "ALL" | "SECTION" | "UNIT";
  whom: string;
  fromMonth: string;
  toMonth: string;
  createdByName: string;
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
  /** The heating price from the Miesto gijos invoices (UAB E47's buildings); null — the published price. */
  heatingInvoices: HeatingInputs | null;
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
      "Nuo 2026-11: ((A + B + C laiptinių ir parkingo skaitliukų kWh) × to mėnesio elektros kaina + laiptinių ir parkingo galios dedamoji) ÷ objekto plotas. " +
      "Iki 2026-10 – pagal lapą: bendros kWh × praėjusio mėnesio kaina ÷ plotas.",
  },
  {
    key: "commonHeatingMicro",
    label: "Bendras šildymas",
    unit: "€/m²",
    digits: 4,
    source:
      "Nuo 2026-11: (Miesto gijų sąskaita be PVM − visų butų šildymas pagal rodmenis × šildymo kaina) ÷ objekto plotas. " +
      "Iki 2026-10: (Miesto gijų sąskaita be PVM − butų sąskaitų „Šildymas“ suma) ÷ objekto plotas.",
  },
];

/** What the bills, meters or invoices give for the cell (value null: not yet), and how. */
function computedOf(r: TariffRow, key: Field): { value: number | null; explain: string; digits: number } | null {
  if (key === "heatingMicro" && r.heatingInvoices) return { value: heatingPriceMicro(r.heatingInvoices), explain: heatingExplain(r.heatingInvoices), digits: 4 };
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
  extras,
  unitOptions,
  sections,
  defaultMonth,
  rows,
  canEdit,
}: {
  buildingId: string;
  companies: Array<{ id: string; name: string }>;
  companyId: string | null;
  /** The company's monthly tariff columns; null — all. */
  columns: string[] | null;
  services: ServicePrice[];
  extras: ExtraLine[];
  unitOptions: Array<{ id: string; label: string }>;
  sections: string[];
  /** The month invoices are written for now ("YYYY-MM"). */
  defaultMonth: string;
  rows: TariffRow[];
  canEdit: boolean;
}) {
  const [editing, setEditing] = useState<TariffRow | null>(null);
  const [editingPrice, setEditingPrice] = useState<ServicePrice | null>(null);
  const [adding, setAdding] = useState(false);
  const [showPast, setShowPast] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [refreshed, setRefreshed] = useState<{ error?: string; success?: string } | null>(null);
  const refresh = () =>
    startRefresh(async () => {
      setRefreshed(await refreshExternalPricesAction(buildingId));
    });
  const [removing, startRemove] = useTransition();
  const activeExtras = extras.filter((x) => x.toMonth >= defaultMonth);
  const pastExtras = extras.filter((x) => x.toMonth < defaultMonth);
  const removeExtra = (x: ExtraLine) => {
    if (!confirm(`Pašalinti eilutę „${x.name}“?\n\nJau išrašytose sąskaitose ji liks.`)) return;
    startRemove(async () => {
      const res = await deleteExtraChargeAction(buildingId, x.id);
      if (res.error) alert(res.error);
    });
  };
  const shown = columns ? COLUMNS.filter((c) => columns.includes(c.key)) : COLUMNS;
  const missingElectricity = shown.some((c) => c.key === "electricityMicro")
    ? rows.filter((r) => !r.preliminary && r.electricityMicro === null).length
    : 0;
  const columnLabel = (key: string | null) => COLUMNS.find((c) => c.key === key);



  return (
    <>
    <CompanyTabs companies={companies} activeId={companyId} label="Išrašytos sąskaitos">
    {companyId && (services.length > 0 || extras.length > 0 || canEdit) && (
      <div className="panel">
        <div className="panel-title">
          <div>
            <h3>Sąskaitos eilutės</h3>
            <span className="muted small-note">Tokia tvarka eilutės rašomos sąskaitoje</span>
          </div>
          {canEdit && (
            <button type="button" className="btn small" onClick={() => setAdding(true)}>
              <PlusIcon /> Papildoma eilutė
            </button>
          )}
        </div>
        <ol className="invoice-lines">
          {services.map((sv) => {
            const col = columnLabel(sv.tariffColumn);
            const scope = SCOPE[sv.scope];
            return (
              <li key={sv.id}>
                <span className="il-name">
                  {sv.name}
                  {scope && <span className="il-tag">{scope}</span>}
                </span>
                <span className="il-price">
                  {sv.priceMicro !== null ? (
                    <>
                      <strong>{fmt(sv.priceMicro, 2)}</strong> {priceUnit(sv)}
                    </>
                  ) : (
                    <span className="muted" title={col ? `Kaina imama iš lentelės „Tarifai pagal mėnesius“: ${col.label}` : undefined}>
                      {col ? `mėnesio tarifas, ${col.unit}` : "pagal buto nustatymus"}
                    </span>
                  )}
                </span>
                <span className="il-tools">
                  {canEdit && sv.priceMicro !== null && (
                    <button type="button" className="icon-btn" onClick={() => setEditingPrice(sv)} aria-label={`Keisti kainą: ${sv.name}`} title="Keisti kainą">
                      <EditIcon />
                    </button>
                  )}
                </span>
              </li>
            );
          })}
          {activeExtras.map((x) => (
            <ExtraItem key={x.id} x={x} canEdit={canEdit} busy={removing} onRemove={() => removeExtra(x)} />
          ))}
        </ol>
        {pastExtras.length > 0 && (
          <div className="il-past">
            <button type="button" className="link-btn" onClick={() => setShowPast((v) => !v)}>
              {showPast ? "Slėpti" : "Rodyti"} pasibaigusias papildomas eilutes ({pastExtras.length})
            </button>
            {showPast && (
              <ul className="invoice-lines past">
                {pastExtras.map((x) => (
                  <ExtraItem key={x.id} x={x} canEdit={canEdit} busy={removing} onRemove={() => removeExtra(x)} />
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    )}
    {shown.length > 0 && (
    <div className="panel">
      <div className="panel-title">
        <div>
          <h3>Tarifai pagal mėnesius</h3>
        </div>
        {canEdit && (
          <button
            type="button"
            className="btn small"
            disabled={refreshing}
            onClick={refresh}
            title="Šildymas ir karštas vanduo — Miesto gijos, šaltas vanduo ir skaitiklio mokestis — Vilniaus vandenys. Atnaujinama ir automatiškai kasdien 12:00."
          >
            {refreshing ? "Atnaujinama…" : "Atnaujinti iš Miesto gijos"}
          </button>
        )}
      </div>
      {refreshed && <div className="tariff-messages"><div className={refreshed.error ? "notice error" : "notice"}>{refreshed.error ?? refreshed.success}</div></div>}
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
                    // The heating price from the invoices is shown next to a different stored one.
                    const invoiceHeat = c.key === "heatingMicro" ? computedOf(r, c.key) : null;
                    const calc = v === null ? computedOf(r, c.key) : invoiceHeat;
                    return (
                      <td
                        key={c.key}
                        className={`num${v === null && calc?.value == null && !r.preliminary ? " tariff-missing" : ""}`}
                        title={calc?.explain}
                      >
                        {v !== null && invoiceHeat?.value != null && invoiceHeat.value !== r.heatingMicro && (
                          <div className="muted small-note">sąsk.: {fmtCalc(invoiceHeat.value, 4)}</div>
                        )}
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
    {adding && companyId && (
      <ExtraDialog
        buildingId={buildingId}
        companyId={companyId}
        unitOptions={unitOptions}
        sections={sections}
        defaultMonth={defaultMonth}
        onClose={() => setAdding(false)}
      />
    )}
    </CompanyTabs>
    </>
  );
}

function ExtraItem({ x, canEdit, busy, onRemove }: { x: ExtraLine; canEdit: boolean; busy: boolean; onRemove: () => void }) {
  return (
    <li className="il-extra">
      <span className="il-name">
        {x.name}
        <span className="il-tag extra">{x.whom}</span>
        <span className="il-tag">{x.fromMonth === x.toMonth ? monthLabel(x.fromMonth) : `${monthLabel(x.fromMonth)} – ${monthLabel(x.toMonth)}`}</span>
      </span>
      <span className="il-price">
        <strong>{fmt(x.priceMicro, 2)}</strong> {priceUnit({ basis: x.basis, unitLabel: "" })}
      </span>
      <span className="il-tools">
        {canEdit && (
          <button type="button" className="icon-btn" disabled={busy} onClick={onRemove} aria-label={`Pašalinti: ${x.name}`} title={`Pašalinti (pridėjo ${x.createdByName})`}>
            <TrashIcon />
          </button>
        )}
      </span>
    </li>
  );
}

function ExtraDialog({
  buildingId,
  companyId,
  unitOptions,
  sections,
  defaultMonth,
  onClose,
}: {
  buildingId: string;
  companyId: string;
  unitOptions: Array<{ id: string; label: string }>;
  sections: string[];
  defaultMonth: string;
  onClose: () => void;
}) {
  const [state, action, pending] = useActionState(addExtraChargeAction.bind(null, buildingId, companyId), {});
  const [target, setTarget] = useState<ExtraLine["target"]>("ALL");
  const [basis, setBasis] = useState<ExtraLine["basis"]>("MONTHLY");
  const [from, setFrom] = useState(defaultMonth);
  const [to, setTo] = useState(defaultMonth);
  useEffect(() => {
    if (state.success) onClose();
  }, [state, onClose]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !document.querySelector(".month-pop") && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal tariff-modal extra-modal" role="dialog" aria-modal="true" aria-labelledby="extra-title" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3 id="extra-title">Papildoma sąskaitos eilutė</h3>
          <button type="button" className="link-btn" onClick={onClose} aria-label="Uždaryti">
            <CloseIcon />
          </button>
        </div>
        <form action={action}>
          <input type="hidden" name="target" value={target} />
          <input type="hidden" name="basis" value={basis} />
          <input type="hidden" name="from" value={from} />
          <input type="hidden" name="to" value={to} />
          <div className="field">
            <label htmlFor="ex-name">Pavadinimas sąskaitoje</label>
            <input id="ex-name" type="text" name="name" required placeholder="pvz. Stogo remontas" autoFocus />
          </div>
          <div className="field-grid-2">
            <div className="field">
              <label htmlFor="ex-price">Kaina</label>
              <div className="input-suffix">
                <input id="ex-price" type="text" name="price" inputMode="decimal" required placeholder="0,00" />
                <span>{basis === "AREA" ? "€/m²" : "€/mėn."}</span>
              </div>
            </div>
            <div className="field">
              <span className="field-label">Skaičiuojama</span>
              <div className="seg-tabs">
                <button type="button" className={basis === "MONTHLY" ? "active" : ""} onClick={() => setBasis("MONTHLY")}>
                  Suma butui
                </button>
                <button type="button" className={basis === "AREA" ? "active" : ""} onClick={() => setBasis("AREA")}>
                  Pagal plotą
                </button>
              </div>
            </div>
          </div>
          <div className="field">
            <span className="field-label">Kam taikoma</span>
            <div className="extra-target">
              <div className="seg-tabs">
                <button type="button" className={target === "ALL" ? "active" : ""} onClick={() => setTarget("ALL")}>
                  Visiems butams
                </button>
                <button type="button" className={target === "SECTION" ? "active" : ""} onClick={() => setTarget("SECTION")} disabled={sections.length === 0}>
                  Korpusui
                </button>
                <button type="button" className={target === "UNIT" ? "active" : ""} onClick={() => setTarget("UNIT")}>
                  Butui
                </button>
              </div>
              {target === "SECTION" && (
                <select name="section" aria-label="Korpusas" required defaultValue="">
                  <option value="" disabled>
                    Korpusas…
                  </option>
                  {sections.map((k) => (
                    <option key={k} value={k}>
                      {k} korpusas
                    </option>
                  ))}
                </select>
              )}
              {target === "UNIT" && (
                <select name="unitId" aria-label="Butas" required defaultValue="">
                  <option value="" disabled>
                    Butas…
                  </option>
                  {unitOptions.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.label}
                    </option>
                  ))}
                </select>
              )}
            </div>
            {target === "ALL" && <div className="muted small-note">Visiems butams, kuriems tą mėnesį rašoma sąskaita.</div>}
          </div>
          <div className="field">
            <span className="field-label">Laikotarpis (paslaugų mėnesiai)</span>
            <div className="extra-period">
              <MonthPicker label="Nuo" value={from} onChange={(v) => { setFrom(v); if (to < v) setTo(v); }} />
              <MonthPicker label="Iki" value={to} min={from} onChange={setTo} />
            </div>
          </div>
          {state.error && <div className="notice error" style={{ marginTop: 12 }}>{state.error}</div>}
          <div className="tariff-modal-actions">
            <button type="button" className="btn" onClick={onClose}>
              Atšaukti
            </button>
            <button type="submit" className="btn primary" disabled={pending}>
              {pending ? "Saugoma…" : "Pridėti"}
            </button>
          </div>
        </form>
      </div>
    </div>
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
              <input id="sp-name" type="text" name="name" defaultValue={service.name} />
            </div>
            <div className="field">
              <label htmlFor="sp-price">Kaina, {service.basis === "AREA" ? "€/m²" : service.basis === "MONTHLY" ? "€/mėn." : `€/${service.unitLabel}`}</label>
              <input id="sp-price" type="text" name="price" inputMode="decimal" defaultValue={service.priceMicro === null ? "" : String(service.priceMicro / 1_000_000).replace(".", ",")} />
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
  const heatPrice = computedOf(row, "heatingMicro");
  const suggestedOf = (key: string) =>
    key === "heatingMicro" && heatPrice?.value != null
      ? fmtCalc(heatPrice.value, 4).replace(/\s/g, "")
      :
    key === "commonElectricityMicro" && common?.value != null
      ? fmtCalc(common.value, 4).replace(/\s/g, "")
      : key === "commonHeatingMicro" && heating?.value != null
        ? fmtCalc(heating.value, 4).replace(/\s/g, "")
        : null;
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
                    placeholder={suggestedOf(c.key) ? `apskaičiuota ${suggestedOf(c.key)}` : "nenustatyta"}
                    title={suggestedOf(c.key) ? "Tab — įrašyti apskaičiuotą" : undefined}
                    onKeyDown={tabFill(suggestedOf(c.key))}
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
