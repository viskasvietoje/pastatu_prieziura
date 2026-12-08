"use client";

import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { deleteUnitAction, updateUnitAction } from "@/lib/actions/unit-actions";
import type { ActionResult } from "@/lib/actions/building-actions";
import { CloseIcon, TrashIcon } from "@/components/icons";
import { UnitFields } from "./unit-fields";
import { OccupantsSection } from "./occupants-section";
import type { InvoiceCompany, OptionalService, UnitRow } from "./units-table";

export function EditUnitForm({
  unit,
  onClose,
  rentEnabled = false,
  optionalServices = [],
  invoiceCompanies = [],
}: {
  unit: UnitRow;
  rentEnabled?: boolean;
  optionalServices?: OptionalService[];
  invoiceCompanies?: InvoiceCompany[];
  buildingId: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const action = updateUnitAction.bind(null, unit.id);
  const [state, formAction, pending] = useActionState<ActionResult, FormData>(action, {});
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const label = unit.projectNumber ?? unit.number;

  async function remove() {
    const typed = prompt(
      `Ištrinti patalpą ${label}?\n\nBus ištrinta viskas: skaitliukų parodymai, sąskaitos, importuoti ir ranka įvesti mokėjimai, likučiai, gyventojų istorija. Banko mokėjimai liks išraše nepriskirti.\n\nPatvirtinimui įveskite „${label}“:`
    );
    if (typed === null) return;
    setDeleting(true);
    const r = await deleteUnitAction(unit.id, typed);
    setDeleting(false);
    if (r.error) {
      setDeleteError(r.error);
      return;
    }
    router.refresh();
    onClose();
  }

  useEffect(() => {
    if (state.success) {
      router.refresh();
      onClose();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal unit-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>
            Butas {unit.number}
            {unit.projectNumber && <span className="muted"> · {unit.projectNumber}</span>}
          </h3>
          <button type="button" className="link-btn" onClick={onClose} aria-label="Uždaryti">
            <CloseIcon />
          </button>
        </div>

        {(state.error || deleteError) && <div className="auth-error">{state.error ?? deleteError}</div>}

        <form action={formAction}>
          <UnitFields defaults={unit} rentEnabled={rentEnabled} optionalServices={optionalServices} invoiceCompanies={invoiceCompanies} />

          <div className="uf-actions">
            <button type="button" className="btn danger" style={{ marginRight: "auto" }} onClick={() => void remove()} disabled={deleting}>
              <TrashIcon /> {deleting ? "Trinama…" : "Ištrinti patalpą"}
            </button>
            <button type="button" className="btn" onClick={onClose}>
              Atšaukti
            </button>
            <button type="submit" className="btn primary" disabled={pending}>
              {pending ? "Saugoma…" : "Išsaugoti"}
            </button>
          </div>
        </form>

        <OccupantsSection
          unitId={unit.id}
          occupants={unit.occupants}
          current={{ name: unit.ownerName, occupancyStatus: unit.occupancyStatus, invoiceEmail: unit.invoiceEmail }}
        />
      </div>
    </div>
  );
}
