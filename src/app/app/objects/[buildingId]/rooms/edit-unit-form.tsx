"use client";

import { useActionState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { updateUnitAction } from "@/lib/actions/unit-actions";
import type { ActionResult } from "@/lib/actions/building-actions";
import { CloseIcon } from "@/components/icons";
import { StatusPicker } from "@/components/status-picker";
import { OwnerFields } from "@/components/owner-fields";
import type { UnitRow } from "./units-table";

export function EditUnitForm({
  unit,
  onClose,
}: {
  unit: UnitRow;
  buildingId: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const action = updateUnitAction.bind(null, unit.id);
  const [state, formAction, pending] = useActionState<ActionResult, FormData>(action, {});

  useEffect(() => {
    if (state.success) {
      router.refresh();
      onClose();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>Redaguoti patalpą {unit.number}</h3>
          <button type="button" className="link-btn" onClick={onClose} aria-label="Uždaryti">
            <CloseIcon />
          </button>
        </div>

        {state.error && <div className="auth-error">{state.error}</div>}

        <form action={formAction}>
          <div className="field-grid-2">
            <div className="auth-field">
              <label htmlFor="eu-projectNumber">Projektinis nr.</label>
              <input
                id="eu-projectNumber"
                name="projectNumber"
                type="text"
                defaultValue={unit.projectNumber ?? ""}
                placeholder="A1-01"
              />
            </div>
            <div className="auth-field">
              <label htmlFor="eu-number">Adresas (buto nr.)</label>
              <input id="eu-number" name="number" type="text" required defaultValue={unit.number} />
            </div>

            <div className="auth-field">
              <label htmlFor="eu-floor">Aukštas</label>
              <input id="eu-floor" name="floor" type="number" required defaultValue={unit.floor} />
            </div>
            <div className="auth-field">
              <label htmlFor="eu-area">Plotas (m²)</label>
              <input id="eu-area" name="area" type="number" step="0.1" required defaultValue={unit.area} />
            </div>

            <div className="auth-field">
              <label htmlFor="eu-type">Tipas</label>
              <select id="eu-type" name="type" defaultValue={unit.type}>
                <option value="RESIDENTIAL">Gyvenamoji</option>
                <option value="COMMERCIAL">Komercinė</option>
              </select>
            </div>
            <div className="auth-field">
              <label htmlFor="eu-meterNumber">Skaitliuko nr.</label>
              <input id="eu-meterNumber" name="meterNumber" type="text" defaultValue={unit.meterNumber ?? ""} />
            </div>

            <div className="auth-field">
              <label htmlFor="eu-registryNumber">Registro nr.</label>
              <input
                id="eu-registryNumber"
                name="registryNumber"
                type="text"
                defaultValue={unit.registryNumber ?? ""}
              />
            </div>
            <div className="auth-field">
              <label htmlFor="eu-uniqueNumber">Unikalus nr.</label>
              <input id="eu-uniqueNumber" name="uniqueNumber" type="text" defaultValue={unit.uniqueNumber ?? ""} />
            </div>

            <div className="auth-field" style={{ gridColumn: "1 / -1" }}>
              <label>Statusas</label>
              <StatusPicker defaultValue={unit.occupancyStatus} />
            </div>

            <OwnerFields
              defaults={{
                ownerName: unit.ownerName,
                ownerType: unit.ownerType,
                ownerCompanyCode: unit.ownerCompanyCode,
                ownerVatCode: unit.ownerVatCode,
              }}
            />
          </div>

          <button type="submit" className="btn primary" style={{ width: "100%", marginTop: 8 }} disabled={pending}>
            {pending ? "Saugoma…" : "Išsaugoti"}
          </button>
        </form>
      </div>
    </div>
  );
}
