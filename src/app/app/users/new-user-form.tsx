"use client";

import { useActionState, useState } from "react";
import { createUserAction } from "@/lib/actions/user-actions";
import type { ActionResult } from "@/lib/actions/building-actions";
import { CloseIcon, PlusIcon } from "@/components/icons";

export function NewUserForm({
  roles,
  buildings,
}: {
  roles: { id: string; name: string }[];
  buildings: { id: string; name: string }[];
}) {
  const [open, setOpen] = useState(false);
  const [state, formAction, pending] = useActionState<ActionResult, FormData>(
    createUserAction,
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
        <PlusIcon /> Pridėti vartotoją
      </button>

      {open && (
        <div className="drawer-backdrop" onClick={() => setOpen(false)}>
          <div className="drawer" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-head">
              <h3>Naujas vartotojas</h3>
              <button type="button" className="link-btn" onClick={() => setOpen(false)} aria-label="Uždaryti">
                <CloseIcon />
              </button>
            </div>

            {state.error && <div className="auth-error">{state.error}</div>}

            <form action={formAction}>
              <div className="auth-field">
                <label htmlFor="name">Vardas, pavardė</label>
                <input id="name" name="name" type="text" required />
              </div>
              <div className="auth-field">
                <label htmlFor="email">El. paštas</label>
                <input id="email" name="email" type="email" required />
              </div>
              <div className="auth-field">
                <label htmlFor="roleId">Rolė</label>
                <select id="roleId" name="roleId" defaultValue={roles[0]?.id}>
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="auth-field">
                <label>Priskirti objektai</label>
                {buildings.map((b) => (
                  <label
                    key={b.id}
                    style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 0" }}
                  >
                    <input type="checkbox" name="buildingIds" value={b.id} />
                    {b.name}
                  </label>
                ))}
              </div>
              <button type="submit" className="btn primary" style={{ width: "100%" }} disabled={pending}>
                {pending ? "Kviečiama…" : "Pakviesti"}
              </button>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
