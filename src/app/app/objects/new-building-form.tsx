"use client";

import { useActionState, useState, type KeyboardEvent } from "react";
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
      <button
        type="button"
        className="object-card object-card-add"
        onClick={() => setOpen(true)}
      >
        <PlusIcon />
        <span className="object-card-name">Naujas objektas</span>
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

            <BuildingForm formAction={formAction} pending={pending} />
          </div>
        </div>
      )}
    </>
  );
}

function BuildingForm({
  formAction,
  pending,
}: {
  formAction: (formData: FormData) => void;
  pending: boolean;
}) {
  const [logoName, setLogoName] = useState("");
  const [name, setName] = useState("");
  // The grey suggestion in an empty field is taken with Tab (as in the address bar).
  const takeOnTab = (suggestion: string) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Tab" && !e.shiftKey && !e.currentTarget.value && suggestion) e.currentTarget.value = suggestion;
  };

  return (
    <form action={formAction}>
      <div className="auth-field">
        <label htmlFor="name">Pastato pavadinimas</label>
        <input id="name" name="name" type="text" required placeholder="pvz. Fontanų Namai" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="auth-field">
        <label htmlFor="address">Adresas</label>
        <input id="address" name="address" type="text" required placeholder={name.trim() || "Žalioji g. 12"} onKeyDown={takeOnTab(name.trim())} />
      </div>
      <div className="auth-field">
        <label htmlFor="city">Miestas</label>
        <input id="city" name="city" type="text" required placeholder="Vilnius" onKeyDown={takeOnTab("Vilnius")} />
      </div>
      <div className="auth-field">
        <label htmlFor="logo">Logo (neprivaloma, PNG/JPG/WEBP, iki 2 MB)</label>
        <input
          id="logo"
          name="logo"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={(e) => setLogoName(e.target.files?.[0]?.name ?? "")}
        />
        {logoName && <span className="muted">{logoName}</span>}
      </div>
      <button type="submit" className="btn primary" style={{ width: "100%" }} disabled={pending}>
        {pending ? "Kuriama…" : "Sukurti objektą"}
      </button>
    </form>
  );
}
