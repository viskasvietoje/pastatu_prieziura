"use client";

import { useActionState, useState } from "react";
import { createBuildingAction, type ActionResult } from "@/lib/actions/building-actions";
import { CloseIcon, PlusIcon } from "@/components/icons";

export function NewBuildingForm() {
  const [open, setOpen] = useState(false);
  const [state, formAction, pending] = useActionState<ActionResult, FormData>(
    createBuildingAction,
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
        <PlusIcon /> Naujas objektas
      </button>

      {open && (
        <div className="drawer-backdrop" onClick={() => setOpen(false)}>
          <div className="drawer" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-head">
              <h3>Naujas objektas</h3>
              <button type="button" className="link-btn" onClick={() => setOpen(false)} aria-label="Uždaryti">
                <CloseIcon />
              </button>
            </div>

            {state.error && <div className="auth-error">{state.error}</div>}

            <form action={formAction}>
              <div className="auth-field">
                <label htmlFor="name">Pastato pavadinimas</label>
                <input id="name" name="name" type="text" required placeholder="Žalioji g. 12" />
              </div>
              <div className="auth-field">
                <label htmlFor="address">Adresas</label>
                <input id="address" name="address" type="text" required placeholder="Žalioji g. 12" />
              </div>
              <div className="auth-field">
                <label htmlFor="city">Miestas</label>
                <input id="city" name="city" type="text" required placeholder="Vilnius" />
              </div>
              <button type="submit" className="btn primary" style={{ width: "100%" }} disabled={pending}>
                {pending ? "Kuriama…" : "Sukurti objektą"}
              </button>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
