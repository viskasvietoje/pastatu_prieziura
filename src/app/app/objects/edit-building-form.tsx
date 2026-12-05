"use client";

import { useActionState, useState } from "react";
import { updateBuildingAction } from "@/lib/actions/building-actions";
import type { ActionResult } from "@/lib/actions/building-actions";
import { CloseIcon, EditIcon } from "@/components/icons";

type Building = {
  id: string;
  name: string;
  address: string;
  city: string;
  logoDataUrl: string | null;
  totalArea: number | null;
};

export function EditBuildingForm({ building }: { building: Building }) {
  const [open, setOpen] = useState(false);
  const action = updateBuildingAction.bind(null, building.id);
  const [state, formAction, pending] = useActionState<ActionResult, FormData>(action, {});

  const [handledState, setHandledState] = useState(state);
  if (state !== handledState) {
    setHandledState(state);
    if (state.success) setOpen(false);
  }

  return (
    <>
      <button
        type="button"
        className="object-card-delete"
        style={{ right: 38 }}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen(true);
        }}
        aria-label={`Redaguoti objektą ${building.name}`}
      >
        <EditIcon />
      </button>

      {open && (
        <div className="drawer-backdrop" onClick={() => setOpen(false)}>
          <div className="drawer" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-head">
              <h3>Redaguoti objektą</h3>
              <button type="button" className="link-btn" onClick={() => setOpen(false)} aria-label="Uždaryti">
                <CloseIcon />
              </button>
            </div>

            {state.error && <div className="auth-error">{state.error}</div>}

            <form action={formAction}>
              <div className="auth-field">
                <label htmlFor="edit-name">Pastato pavadinimas</label>
                <input id="edit-name" name="name" type="text" required defaultValue={building.name} />
              </div>
              <div className="auth-field">
                <label htmlFor="edit-address">Adresas</label>
                <input id="edit-address" name="address" type="text" required defaultValue={building.address} />
              </div>
              <div className="auth-field">
                <label htmlFor="edit-city">Miestas</label>
                <input id="edit-city" name="city" type="text" required defaultValue={building.city} />
              </div>
              <div className="auth-field">
                <label htmlFor="edit-area">Bendras projekto plotas, m²</label>
                <input
                  id="edit-area"
                  name="totalArea"
                  type="text"
                  inputMode="decimal"
                  defaultValue={building.totalArea === null ? "" : String(building.totalArea).replace(".", ",")}
                />
              </div>

              {building.logoDataUrl && (
                <div className="auth-field">
                  <label>Dabartinis logo</label>
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={building.logoDataUrl}
                      alt=""
                      style={{ width: 48, height: 48, objectFit: "contain", background: "#f7f9fc", borderRadius: 8 }}
                    />
                    <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                      <input type="checkbox" name="removeLogo" />
                      Pašalinti logo
                    </label>
                  </div>
                </div>
              )}

              <div className="auth-field">
                <label htmlFor="edit-logo">
                  {building.logoDataUrl ? "Pakeisti logo" : "Logo"} (PNG/JPG/WEBP, iki 2 MB)
                </label>
                <input id="edit-logo" name="logo" type="file" accept="image/png,image/jpeg,image/webp" />
              </div>

              <button type="submit" className="btn primary" style={{ width: "100%" }} disabled={pending}>
                {pending ? "Saugoma…" : "Išsaugoti"}
              </button>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
