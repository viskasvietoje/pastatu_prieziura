"use client";

import { useActionState, useEffect, useState } from "react";
import { CloseIcon, EditIcon } from "@/components/icons";
import { MONTHS_LT } from "@/lib/readings";
import Link from "next/link";
import { electricityExplain, electricityPriceMicro, type ElectricityInputs } from "@/lib/tariffs/electricity";
import { commonElectricityExplain, commonElectricityMicro, type CommonElectricityInputs } from "@/lib/tariffs/common-electricity";
import { saveTariffMonthAction } from "@/lib/actions/tariff-actions";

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
  note: string | null;
  electricity: ElectricityInputs | null;
  preliminary: boolean;
};

type Field = "heatingMicro" | "hotWaterMicro" | "coldWaterMicro" | "meterFeeMicro" | "electricityMicro" | "commonElectricityMicro";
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
];

/** What the bills or the meters give for the cell, and how. */
function computedOf(r: TariffRow, key: Field): { value: number; explain: string; digits: number } | null {
  if (key === "electricityMicro" && r.electricity) {
    const v = electricityPriceMicro(r.electricity);
    return v === null ? null : { value: v, explain: `Iš sąskaitų: ${electricityExplain(r.electricity)}`, digits: 3 };
  }
  if (key === "commonElectricityMicro") {
    const v = commonElectricityMicro(r.common);
    return v === null ? null : { value: v, explain: `Apskaičiuota: ${commonElectricityExplain(r.common)}`, digits: 4 };
  }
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
  rows,
  canEdit,
}: {
  buildingId: string;
  rows: TariffRow[];
  canEdit: boolean;
}) {
  const [editing, setEditing] = useState<TariffRow | null>(null);
  const missingElectricity = rows.filter((r) => !r.preliminary && r.electricityMicro === null).length;



  return (
    <div className="panel">
      <div className="panel-title">
        <div>
          <h3>Tarifai pagal mėnesius</h3>
          <span className="muted">
            Kainos be PVM. Šildymas ir karštas vanduo – Miesto gijos (verslui), atnaujinami automatiškai kiekvieno mėnesio 2 d.
            12:00. Šaltas vanduo ir skaitiklio mokestis – Vilniaus vandenys.
          </span>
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
              {COLUMNS.map((c) => (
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
                  {COLUMNS.map((c) => {
                    const v = fmt(r[c.key], c.digits);
                    const calc = computedOf(r, c.key);
                    const word = c.key === "electricityMicro" ? "sąskaitas" : "skaičiavimą";
                    const sub =
                      calc === null
                        ? null
                        : v === null
                          ? "apskaičiuota, neįrašyta"
                          : calc.value === r[c.key]
                            ? `pagal ${word}`
                            : `${c.key === "electricityMicro" ? "iš sąskaitų" : "apskaičiuota"} ${fmtCalc(calc.value, calc.digits)}`;
                    return (
                      <td
                        key={c.key}
                        className={`num${v === null && calc === null && !r.preliminary ? " tariff-missing" : ""}`}
                        title={calc?.explain}
                      >
                        {v ?? (calc ? <span className="muted">{fmtCalc(calc.value, calc.digits)}</span> : <span className="muted">—</span>)}
                        {sub && <div className="th-unit">{sub}</div>}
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
      {editing && <EditDialog buildingId={buildingId} row={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function EditDialog({ buildingId, row, onClose }: { buildingId: string; row: TariffRow; onClose: () => void }) {
  const [state, action, pending] = useActionState(saveTariffMonthAction.bind(null, buildingId, row.year, row.month), {});
  const computed = row.electricity ? electricityPriceMicro(row.electricity) : null;
  const common = computedOf(row, "commonElectricityMicro");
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
                    placeholder={
                      c.key === "commonElectricityMicro" && common ? `apskaičiuota ${fmtCalc(common.value, 4)}` : "nenustatyta"
                    }
                  />
                </div>
            ))}
          </div>
          <p className="muted small-note" style={{ marginTop: 12 }}>
            {computed !== null ? `Iš sąskaitų: ${electricityExplain(row.electricity!)}. ` : ""}
            Elektros kaina apskaičiuojama iš ESO ir Enefit sąskaitų (lapas{" "}
            <Link href={`/app/objects/${buildingId}/suppliers`}>Tiekėjai</Link>), kai mėnesiui jos dar nėra; įrašytos kainos
            nekeičiamos automatiškai.
          </p>
          <p className="muted small-note">
            Bendra elektra: {common ? common.explain.replace("Apskaičiuota: ", "") : "trūksta duomenų"}. Palikus tuščią, rodoma
            apskaičiuota reikšmė; įrašoma tik tai, ką įvedate.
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
