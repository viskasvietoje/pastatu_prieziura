"use client";

import { useId, useState } from "react";
import { monthInputValue } from "@/lib/unit-invoicing";
import { StatusPicker } from "@/components/status-picker";
import { OwnerFields } from "@/components/owner-fields";
import type { UnitRow } from "./units-table";

/**
 * The full set of unit fields, shared by the create and edit forms so the
 * two can never drift apart — adding a field here adds it to both.
 */
export function UnitFields({ defaults }: { defaults?: Partial<UnitRow> }) {
  const id = useId();
  const [issue, setIssue] = useState(defaults?.issueInvoice ?? false);
  const [status, setStatus] = useState<string>(defaults?.occupancyStatus ?? "VACANT");

  return (
    <div className="field-grid-2">
      <div className="auth-field">
        <label htmlFor={`${id}-projectNumber`}>Projektinis nr.</label>
        <input
          id={`${id}-projectNumber`}
          name="projectNumber"
          type="text"
          defaultValue={defaults?.projectNumber ?? ""}
          placeholder="A1-01"
        />
      </div>
      <div className="auth-field">
        <label htmlFor={`${id}-number`}>Adresas (buto nr.)</label>
        <input id={`${id}-number`} name="number" type="text" required defaultValue={defaults?.number ?? ""} placeholder="14" />
      </div>

      <div className="auth-field">
        <label htmlFor={`${id}-floor`}>Aukštas</label>
        <input id={`${id}-floor`} name="floor" type="number" required defaultValue={defaults?.floor ?? ""} />
      </div>
      <div className="auth-field">
        <label htmlFor={`${id}-area`}>Plotas (m²)</label>
        <input id={`${id}-area`} name="area" type="number" step="0.1" required defaultValue={defaults?.area ?? ""} />
      </div>

      <div className="auth-field">
        <label htmlFor={`${id}-type`}>Tipas</label>
        <select id={`${id}-type`} name="type" defaultValue={defaults?.type ?? "RESIDENTIAL"}>
          <option value="RESIDENTIAL">Gyvenamoji</option>
          <option value="COMMERCIAL">Komercinė</option>
        </select>
      </div>
      <div className="auth-field">
        <label htmlFor={`${id}-meterNumber`}>Skaitliuko nr.</label>
        <input id={`${id}-meterNumber`} name="meterNumber" type="text" defaultValue={defaults?.meterNumber ?? ""} />
        <label className="checkrow" htmlFor={`${id}-trackElectricity`}>
          <input
            id={`${id}-trackElectricity`}
            name="trackElectricity"
            type="checkbox"
            defaultChecked={defaults?.trackElectricity ?? true}
          />
          Elektra sekama (rodmenys privalomi)
        </label>
        <label className="checkrow" htmlFor={`${id}-issueInvoice`}>
          <input
            id={`${id}-issueInvoice`}
            name="issueInvoice"
            type="checkbox"
            checked={issue}
            onChange={(e) => setIssue(e.target.checked)}
          />
          Rašoma sąskaita
        </label>
        {issue && (
          <div className="invoice-period">
            <label htmlFor={`${id}-invoiceFrom`}>nuo</label>
            <input
              id={`${id}-invoiceFrom`}
              name="invoiceFrom"
              type="month"
              defaultValue={monthInputValue(defaults?.invoiceFromYear, defaults?.invoiceFromMonth)}
              title="Pirmas mėnuo, už kurį rašoma sąskaita (tuščia – neribota)"
            />
            <label htmlFor={`${id}-invoiceTo`}>iki</label>
            <input
              id={`${id}-invoiceTo`}
              name="invoiceTo"
              type="month"
              defaultValue={monthInputValue(defaults?.invoiceToYear, defaults?.invoiceToMonth)}
              title="Paskutinis mėnuo, už kurį rašoma sąskaita (tuščia – neribota)"
            />
          </div>
        )}
      </div>

      <div className="auth-field">
        <label htmlFor={`${id}-registryNumber`}>Registro nr.</label>
        <input id={`${id}-registryNumber`} name="registryNumber" type="text" defaultValue={defaults?.registryNumber ?? ""} />
      </div>
      <div className="auth-field">
        <label htmlFor={`${id}-uniqueNumber`}>Unikalus nr.</label>
        <input id={`${id}-uniqueNumber`} name="uniqueNumber" type="text" defaultValue={defaults?.uniqueNumber ?? ""} />
      </div>

      <div className="auth-field" style={{ gridColumn: "1 / -1" }}>
        <label>Būsena</label>
        <StatusPicker defaultValue={defaults?.occupancyStatus} onChange={setStatus} />
      </div>

      <OwnerFields
        tenant={status === "RENTED"}
        defaults={{
          ownerName: defaults?.ownerName,
          ownerType: defaults?.ownerType,
          ownerCompanyCode: defaults?.ownerCompanyCode,
          ownerVatCode: defaults?.ownerVatCode,
        }}
      />
    </div>
  );
}
