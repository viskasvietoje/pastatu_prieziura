"use client";

import { useActionState, useState } from "react";
import { createUnitAction } from "@/lib/actions/unit-actions";
import type { ActionResult } from "@/lib/actions/building-actions";
import { CloseIcon, PlusIcon } from "@/components/icons";
import { StatusPicker } from "@/components/status-picker";

export function NewUnitForm({ buildingId }: { buildingId: string }) {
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
      <button className="btn primary" type="button" onClick={() => setOpen(true)}>
        <PlusIcon /> Nauja patalpa
      </button>

      {open && (
        <div className="drawer-backdrop" onClick={() => setOpen(false)}>
          <div className="drawer" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-head">
              <h3>Nauja patalpa</h3>
              <button type="button" className="link-btn" onClick={() => setOpen(false)} aria-label="Uždaryti">
                <CloseIcon />
              </button>
            </div>

            {state.error && <div className="auth-error">{state.error}</div>}

            <form action={formAction}>
              <input type="hidden" name="buildingId" value={buildingId} />
              <div className="auth-field">
                <label htmlFor="number">Adresas (buto nr.)</label>
                <input id="number" name="number" type="text" required placeholder="14" />
              </div>
              <div className="auth-field">
                <label htmlFor="floor">Aukštas</label>
                <input id="floor" name="floor" type="number" required />
              </div>
              <div className="auth-field">
                <label htmlFor="area">Plotas (m²)</label>
                <input id="area" name="area" type="number" step="0.1" required />
              </div>
              <div className="auth-field">
                <label htmlFor="type">Tipas</label>
                <select id="type" name="type" defaultValue="RESIDENTIAL">
                  <option value="RESIDENTIAL">Gyvenamoji</option>
                  <option value="COMMERCIAL">Komercinė</option>
                </select>
              </div>
              <div className="auth-field">
                <label>Statusas</label>
                <StatusPicker />
              </div>
              <div className="auth-field">
                <label htmlFor="ownerName">Savininkas</label>
                <input id="ownerName" name="ownerName" type="text" placeholder="Vardas arba įmonė" />
              </div>
              <button type="submit" className="btn primary" style={{ width: "100%" }} disabled={pending}>
                {pending ? "Kuriama…" : "Pridėti patalpą"}
              </button>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
