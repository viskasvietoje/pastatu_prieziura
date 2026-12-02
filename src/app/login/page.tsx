"use client";

import { useActionState } from "react";
import Link from "next/link";
import { loginAction, type LoginResult } from "@/lib/actions/login-action";

export default function LoginPage() {
  const [state, formAction, pending] = useActionState<LoginResult, FormData>(loginAction, {});

  return (
    <div className="auth-shell">
      <div className="auth-card">
        <h1>Prisijungti</h1>
        <p className="muted" style={{ marginBottom: 22 }}>
          Pastatų priežiūros administravimo sistema
        </p>

        {state.error && <div className="auth-error">{state.error}</div>}

        <form action={formAction}>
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
              autoComplete="current-password"
            />
          </div>
          <button type="submit" className="btn primary" style={{ width: "100%" }} disabled={pending}>
            {pending ? "Jungiamasi…" : "Prisijungti"}
          </button>
        </form>

        <div className="auth-foot">
          Neturite paskyros? <Link href="/register">Registruoti įmonę</Link>
        </div>
      </div>
    </div>
  );
}
