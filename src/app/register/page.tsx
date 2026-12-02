"use client";

import { useActionState } from "react";
import Link from "next/link";
import { registerAction, type RegisterResult } from "@/lib/actions/register-action";

export default function RegisterPage() {
  const [state, formAction, pending] = useActionState<RegisterResult, FormData>(
    registerAction,
    {}
  );

  return (
    <div className="auth-shell">
      <div className="auth-card">
        <h1>Registruoti įmonę</h1>
        <p className="muted" style={{ marginBottom: 22 }}>
          Susikurkite naują darbo erdvę ir administratoriaus paskyrą
        </p>

        {state.error && <div className="auth-error">{state.error}</div>}

        <form action={formAction}>
          <div className="auth-field">
            <label htmlFor="companyName">Įmonės / organizacijos pavadinimas</label>
            <input id="companyName" name="companyName" type="text" required />
          </div>
          <div className="auth-field">
            <label htmlFor="name">Jūsų vardas, pavardė</label>
            <input id="name" name="name" type="text" required autoComplete="name" />
          </div>
          <div className="auth-field">
            <label htmlFor="email">El. paštas</label>
            <input id="email" name="email" type="email" required autoComplete="email" />
          </div>
          <div className="auth-field">
            <label htmlFor="password">Slaptažodis</label>
            <input
              id="password"
              name="password"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
            />
          </div>
          <button type="submit" className="btn primary" style={{ width: "100%" }} disabled={pending}>
            {pending ? "Kuriama…" : "Sukurti paskyrą"}
          </button>
        </form>

        <div className="auth-foot">
          Jau turite paskyrą? <Link href="/login">Prisijungti</Link>
        </div>
      </div>
    </div>
  );
}
