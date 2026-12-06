"use client";

import { useId } from "react";

export function OwnerFields({
  defaults,
  tenant = false,
}: {
  /** The unit is rented: the person is the tenant, not the owner. */
  tenant?: boolean;
  defaults?: {
    ownerName?: string | null;
    ownerType?: "INDIVIDUAL" | "COMPANY";
    ownerCompanyCode?: string | null;
    ownerVatCode?: string | null;
  };
}) {
  const id = useId();
  const ownerType = defaults?.ownerType ?? "INDIVIDUAL";

  return (
    <>
      <div className="auth-field" style={{ gridColumn: "1 / -1" }}>
        <label htmlFor={`${id}-name`}>{tenant ? "Nuomininkas" : "Savininkas"}</label>
        <input
          id={`${id}-name`}
          name="ownerName"
          type="text"
          defaultValue={defaults?.ownerName ?? ""}
          placeholder="Vardas, pavardė arba įmonės pavadinimas"
        />
      </div>

      <div className="auth-field" style={{ gridColumn: "1 / -1" }}>
        <label>{tenant ? "Nuomininko tipas" : "Savininko tipas"}</label>
        <div className="toggle-group">
          <label className="toggle-bubble">
            <input type="radio" name="ownerType" value="INDIVIDUAL" defaultChecked={ownerType === "INDIVIDUAL"} />
            Fizinis asmuo
          </label>
          <label className="toggle-bubble">
            <input type="radio" name="ownerType" value="COMPANY" defaultChecked={ownerType === "COMPANY"} />
            Juridinis asmuo
          </label>
        </div>
      </div>

      <div className="company-fields" style={{ gridColumn: "1 / -1" }}>
        <div className="auth-field">
          <label htmlFor={`${id}-code`}>Įmonės kodas</label>
          <input
            id={`${id}-code`}
            name="ownerCompanyCode"
            type="text"
            defaultValue={defaults?.ownerCompanyCode ?? ""}
          />
        </div>
        <div className="auth-field">
          <label htmlFor={`${id}-vat`}>PVM mokėtojo kodas</label>
          <input id={`${id}-vat`} name="ownerVatCode" type="text" defaultValue={defaults?.ownerVatCode ?? ""} />
        </div>
      </div>
    </>
  );
}
