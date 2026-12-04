"use client";

import { useActionState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { updateUnitAction } from "@/lib/actions/unit-actions";
import type { ActionResult } from "@/lib/actions/building-actions";
import { CloseIcon } from "@/components/icons";
import { UnitFields } from "./unit-fields";
import { OccupantsSection } from "./occupants-section";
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
          <UnitFields defaults={unit} />

          <button type="submit" className="btn primary" style={{ width: "100%", marginTop: 8 }} disabled={pending}>
            {pending ? "Saugoma…" : "Išsaugoti"}
          </button>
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
