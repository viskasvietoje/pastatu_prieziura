"use client";

import { useActionState, useState } from "react";
import { createUnitAction } from "@/lib/actions/unit-actions";
import type { ActionResult } from "@/lib/actions/building-actions";
import { CloseIcon, PlusIcon } from "@/components/icons";
import { UnitFields } from "./unit-fields";
import type { InvoiceCompany, OptionalService } from "./units-table";

export function NewUnitForm({
  buildingId,
  rentEnabled = false,
  optionalServices = [],
  invoiceCompanies = [],
}: {
  buildingId: string;
  rentEnabled?: boolean;
  optionalServices?: OptionalService[];
  invoiceCompanies?: InvoiceCompany[];
}) {
  const [open, setOpen] = useState(false);
  const [state, formAction, pending] = useActionState<ActionResult, FormData>(
    createUnitAction,
    {}
  );

  const [handledState, setHandledState] = useState(state);
  if (state !== handledState) {
    setHandledState(state);
    if (state.success) setOpen(false);
  }

  return (
    <>
      <button
        className="btn primary"
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Nauja patalpa"
        title="Nauja patalpa"
      >
        <PlusIcon />
      </button>

      {open && (
        <div className="modal-backdrop" onClick={() => setOpen(false)}>
          <div className="modal unit-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>Nauja patalpa</h3>
              <button type="button" className="link-btn" onClick={() => setOpen(false)} aria-label="Uždaryti">
                <CloseIcon />
              </button>
            </div>

            {state.error && <div className="auth-error">{state.error}</div>}

            <form action={formAction}>
              <input type="hidden" name="buildingId" value={buildingId} />
              <UnitFields rentEnabled={rentEnabled} optionalServices={optionalServices} invoiceCompanies={invoiceCompanies} />

              <div className="uf-actions">
                <button type="button" className="btn" onClick={() => setOpen(false)}>
                  Atšaukti
                </button>
                <button type="submit" className="btn primary" disabled={pending}>
                  {pending ? "Kuriama…" : "Pridėti patalpą"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
