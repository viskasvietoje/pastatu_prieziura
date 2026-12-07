"use client";

import { useActionState, useState, useTransition } from "react";
import Link from "next/link";
import { startAuthentication } from "@simplewebauthn/browser";
import { loginAction, passkeyLoginAction, passkeyLoginOptionsAction, type LoginResult } from "@/lib/actions/login-action";

export default function LoginPage() {
  const [state, formAction, pending] = useActionState<LoginResult, FormData>(loginAction, {});
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pkError, setPkError] = useState<string | null>(null);
  const [pkPending, startPk] = useTransition();
  const needCode = Boolean(state.needCode);

  const withPasskey = () => {
    setPkError(null);
    startPk(async () => {
      try {
        const options = await passkeyLoginOptionsAction();
        const answer = await startAuthentication(options);
        const res = await passkeyLoginAction(JSON.stringify(answer));
        if (res?.error) setPkError(res.error);
      } catch (err) {
        // NEXT_REDIRECT comes through here on success.
        if (err && typeof err === "object" && "digest" in err && String((err as { digest: unknown }).digest).startsWith("NEXT_REDIRECT")) throw err;
        setPkError("Prisijungimas su raktu atšauktas arba nepavyko.");
      }
    });
  };

  return (
    <div className="auth-shell">
      <div className="auth-card">
        <h1 style={{ marginBottom: 22 }}>Prisijungti</h1>

        {(state.error || pkError) && <div className="auth-error">{state.error ?? pkError}</div>}

        <form action={formAction}>
          <div className="auth-field" hidden={needCode}>
            <label htmlFor="email">El. paštas</label>
            <input id="email" name="email" type="email" required autoComplete="username webauthn" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="auth-field" hidden={needCode}>
            <label htmlFor="password">Slaptažodis</label>
            <input
              id="password"
              name="password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          {needCode && (
            <div className="auth-field">
              <label htmlFor="code">Kodas iš autentifikavimo programėlės</label>
              <input
                id="code"
                name="code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9 ]{6,7}"
                maxLength={7}
                required
                autoFocus
                placeholder="123 456"
                className="otp-input"
              />
              <div className="muted small-note">Įveskite 6 skaitmenų kodą (Google Authenticator, 1Password ir pan.).</div>
            </div>
          )}
          <button type="submit" className="btn primary" style={{ width: "100%" }} disabled={pending}>
            {pending ? "Jungiamasi…" : needCode ? "Patvirtinti" : "Prisijungti"}
          </button>
        </form>

        {!needCode && (
          <>
            <div className="auth-or">
              <span>arba</span>
            </div>
            <button type="button" className="btn" style={{ width: "100%" }} onClick={withPasskey} disabled={pkPending}>
              {pkPending ? "Laukiama rakto…" : "Prisijungti su Passkey"}
            </button>
          </>
        )}

        <div className="auth-foot">
          Neturite paskyros? <Link href="/register">Registruotis</Link>
        </div>
      </div>
    </div>
  );
}
