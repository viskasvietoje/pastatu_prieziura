"use client";

import { useActionState, useId, useState } from "react";
import { useRouter } from "next/navigation";
import { addOccupantAction, deleteOccupantAction } from "@/lib/actions/occupant-actions";
import type { ActionResult } from "@/lib/actions/building-actions";
import { TrashIcon } from "@/components/icons";

export type OccupantRow = {
  id: string;
  fromYear: number;
  fromMonth: number;
  occupancyStatus: "VACANT" | "RENTED" | "SOLD";
  name: string | null;
  invoiceEmail: string | null;
};

const ROLE: Record<OccupantRow["occupancyStatus"], string> = {
  RENTED: "Nuomininkas",
  SOLD: "Savininkas",
  VACANT: "Laisvas",
};

const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;

function nextMonth() {
  const d = new Date();
  return ym(d.getMonth() === 11 ? d.getFullYear() + 1 : d.getFullYear(), ((d.getMonth() + 1) % 12) + 1);
}

/**
 * Owner/tenant history: a change is entered with the month it takes effect;
 * invoices from that month go to the new person, earlier debt stays with the old one.
 */
export function OccupantsSection({
  unitId,
  occupants,
  current,
}: {
  unitId: string;
  occupants: OccupantRow[];
  /** The unit's own fields, shown while there is no history yet. */
  current: { name: string | null; occupancyStatus: OccupantRow["occupancyStatus"]; invoiceEmail: string | null };
}) {
  const id = useId();
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [ownerType, setOwnerType] = useState<"INDIVIDUAL" | "COMPANY">("INDIVIDUAL");
  const [state, formAction, pending] = useActionState<ActionResult, FormData>(async (prev, fd) => {
    const result = await addOccupantAction(unitId, prev, fd);
    if (result.success) {
      setAdding(false);
      router.refresh();
    }
    return result;
  }, {});
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const sorted = [...occupants].sort((a, b) => b.fromYear * 12 + b.fromMonth - (a.fromYear * 12 + a.fromMonth));
  const rows =
    sorted.length > 0
      ? sorted.map((o, i) => ({ ...o, first: i === sorted.length - 1 }))
      : [{ id: "", fromYear: 0, fromMonth: 0, ...current, first: true }];

  async function remove(occupantId: string) {
    if (!confirm("Ištrinti šį pakeitimą? Jo laikotarpio sąskaitos ir mokėjimai vėl atiteks ankstesniam.")) return;
    const r = await deleteOccupantAction(occupantId);
    if (r.error) setDeleteError(r.error);
    else router.refresh();
  }

  return (
    <div className="occupants">
      <div className="occupants-head">
        <h4>Savininkai ir nuomininkai</h4>
        {!adding && (
          <button type="button" className="btn small" onClick={() => setAdding(true)}>
            Keisti nuo mėnesio…
          </button>
        )}
      </div>

      <ul className="occupant-list">
        {rows.map((o) => (
          <li key={o.id || "current"}>
            <span className="occupant-period">{o.first ? "Iki pakeitimo" : `Nuo ${ym(o.fromYear, o.fromMonth)}`}</span>
            <span>
              <strong>{o.name ?? "—"}</strong> <span className="muted">· {ROLE[o.occupancyStatus]}</span>
              {o.invoiceEmail && <div className="muted small-note">{o.invoiceEmail}</div>}
            </span>
            {!o.first && (
              <button type="button" className="link-btn" aria-label="Ištrinti pakeitimą" onClick={() => void remove(o.id)}>
                <TrashIcon />
              </button>
            )}
          </li>
        ))}
      </ul>
      {deleteError && <div className="auth-error">{deleteError}</div>}

      {adding && (
        <form action={formAction} className="occupant-form">
          <p className="muted small-note">
            Nuo nurodyto mėnesio sąskaitos bus išrašomos naujam savininkui / nuomininkui. Ankstesnio skola ir istorija
            lieka jam — finansuose ją matysite paspaudę ant buto.
          </p>
          {state.error && <div className="auth-error">{state.error}</div>}
          <div className="field-grid-2">
            <div className="auth-field">
              <label htmlFor={`${id}-from`}>Galioja nuo (sąskaitų mėnuo)</label>
              <input id={`${id}-from`} name="from" type="month" required defaultValue={nextMonth()} />
            </div>
            <div className="auth-field">
              <label htmlFor={`${id}-status`}>Kas tai</label>
              <select id={`${id}-status`} name="occupancyStatus" defaultValue="RENTED">
                <option value="RENTED">Nuomininkas</option>
                <option value="SOLD">Savininkas</option>
                <option value="VACANT">Laisvas (sąskaitos nerašomos)</option>
              </select>
            </div>
            <div className="auth-field" style={{ gridColumn: "1 / -1" }}>
              <label htmlFor={`${id}-name`}>Vardas, pavardė arba įmonė</label>
              <input id={`${id}-name`} name="name" type="text" />
            </div>
            <div className="auth-field" style={{ gridColumn: "1 / -1" }}>
              <div className="toggle-group">
                <label className="toggle-bubble">
                  <input
                    type="radio"
                    name="ownerType"
                    value="INDIVIDUAL"
                    checked={ownerType === "INDIVIDUAL"}
                    onChange={() => setOwnerType("INDIVIDUAL")}
                  />
                  Fizinis asmuo
                </label>
                <label className="toggle-bubble">
                  <input
                    type="radio"
                    name="ownerType"
                    value="COMPANY"
                    checked={ownerType === "COMPANY"}
                    onChange={() => setOwnerType("COMPANY")}
                  />
                  Juridinis asmuo
                </label>
              </div>
            </div>
            {ownerType === "COMPANY" && (
              <>
                <div className="auth-field">
                  <label htmlFor={`${id}-code`}>Įmonės kodas</label>
                  <input id={`${id}-code`} name="companyCode" type="text" />
                </div>
                <div className="auth-field">
                  <label htmlFor={`${id}-vat`}>PVM mokėtojo kodas</label>
                  <input id={`${id}-vat`} name="vatCode" type="text" />
                </div>
              </>
            )}
            <div className="auth-field">
              <label htmlFor={`${id}-email`}>El. paštas sąskaitoms</label>
              <input id={`${id}-email`} name="invoiceEmail" type="email" />
            </div>
            <div className="auth-field">
              <label htmlFor={`${id}-phone`}>Telefonas</label>
              <input id={`${id}-phone`} name="phone" type="tel" />
            </div>
            <div className="auth-field" style={{ gridColumn: "1 / -1" }}>
              <label htmlFor={`${id}-bcc`}>Papildomi el. paštai (kopija, atskirti kableliu)</label>
              <input id={`${id}-bcc`} name="bccEmails" type="text" />
            </div>
            <div className="auth-field" style={{ gridColumn: "1 / -1" }}>
              <label htmlFor={`${id}-address`}>Adresas sąskaitoje</label>
              <input id={`${id}-address`} name="address" type="text" />
            </div>
            <div className="auth-field" style={{ gridColumn: "1 / -1" }}>
              <label htmlFor={`${id}-note`}>Pastaba</label>
              <input id={`${id}-note`} name="note" type="text" />
            </div>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="submit" className="btn primary" disabled={pending}>
              {pending ? "Saugoma…" : "Išsaugoti pakeitimą"}
            </button>
            <button type="button" className="btn" onClick={() => setAdding(false)}>
              Atšaukti
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
