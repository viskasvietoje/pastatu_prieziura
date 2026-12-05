"use client";

import { useId } from "react";
import { StatusPicker } from "@/components/status-picker";
import { OwnerFields } from "@/components/owner-fields";
import type { UnitRow } from "./units-table";

/**
 * The full set of unit fields, shared by the create and edit forms so the
 * two can never drift apart — adding a field here adds it to both.
 */
export function UnitFields({ defaults }: { defaults?: Partial<UnitRow> }) {
  const id = useId();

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
          <input id={`${id}-issueInvoice`} name="issueInvoice" type="checkbox" defaultChecked={defaults?.issueInvoice ?? false} />
          Rašoma sąskaita
        </label>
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
        <StatusPicker defaultValue={defaults?.occupancyStatus} />
      </div>

      <OwnerFields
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
