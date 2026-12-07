"use client";

import { useId } from "react";

/** The owner's (or, for a rented unit, the tenant's) name and legal form. */
export function OwnerFields({
  defaults,
  tenant = false,
  afterName,
}: {
  /** Shown right under the name row (e.g. the rent price of a rented unit). */
  afterName?: React.ReactNode;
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
      <div className="uf-owner">
        <div className="auth-field">
          <label htmlFor={`${id}-name`}>{tenant ? "Nuomininkas" : "Savininkas"}</label>
          <input
            id={`${id}-name`}
            name="ownerName"
            type="text"
            defaultValue={defaults?.ownerName ?? ""}
            placeholder="Vardas, pavardė arba įmonė"
          />
        </div>
        <div className="toggle-group uf-seg" role="radiogroup" aria-label={tenant ? "Nuomininko tipas" : "Savininko tipas"}>
          <label className="toggle-bubble">
            <input type="radio" name="ownerType" value="INDIVIDUAL" defaultChecked={ownerType === "INDIVIDUAL"} />
            Fizinis
          </label>
          <label className="toggle-bubble">
            <input type="radio" name="ownerType" value="COMPANY" defaultChecked={ownerType === "COMPANY"} />
            Juridinis
          </label>
        </div>
      </div>
      {afterName}

      <div className="company-fields">
        <div className="auth-field">
          <label htmlFor={`${id}-code`}>Įmonės kodas</label>
          <input id={`${id}-code`} name="ownerCompanyCode" type="text" defaultValue={defaults?.ownerCompanyCode ?? ""} />
        </div>
        <div className="auth-field">
          <label htmlFor={`${id}-vat`}>PVM mokėtojo kodas</label>
          <input id={`${id}-vat`} name="ownerVatCode" type="text" defaultValue={defaults?.ownerVatCode ?? ""} />
        </div>
      </div>
    </>
  );
}
