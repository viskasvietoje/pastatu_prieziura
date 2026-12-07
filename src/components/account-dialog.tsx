"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { startRegistration } from "@simplewebauthn/browser";
import {
  addPasskeyAction,
  changeMyPasswordAction,
  confirmTotpAction,
  deletePasskeyAction,
  disableTotpAction,
  myAccountAction,
  passkeyOptionsAction,
  startTotpAction,
  updateMyNameAction,
  type AccountInfo,
  type AccountResult,
} from "@/lib/actions/account-actions";
import { CloseIcon, TrashIcon } from "@/components/icons";

const when = (iso: string) => new Date(iso).toLocaleDateString("lt-LT");

/** The signed-in person's own account: name, password, two-step sign-in, passkeys. */
export function AccountDialog({ onClose }: { onClose: () => void }) {
  const [info, setInfo] = useState<AccountInfo | null>(null);
  const reload = useCallback(() => myAccountAction().then(setInfo), []);
  useEffect(() => {
    void reload();
  }, [reload]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal account-modal" role="dialog" aria-modal="true" aria-labelledby="me-title" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h3 id="me-title">Mano paskyra</h3>
            {info && <div className="muted">{info.email}</div>}
          </div>
          <button type="button" className="link-btn" onClick={onClose} aria-label="Uždaryti">
            <CloseIcon />
          </button>
        </div>
        {!info ? (
          <div className="muted" style={{ padding: 20 }}>
            Kraunama…
          </div>
        ) : (
          <>
            <NameSection info={info} />
            <PasswordSection />
            <TotpSection enabled={info.totpEnabled} onChange={reload} />
            <PasskeySection passkeys={info.passkeys} onChange={reload} />
          </>
        )}
      </div>
    </div>
  );
}

function Note({ r }: { r: AccountResult | null }) {
  if (!r) return null;
  return <div className={`notice ${r.error ? "error" : "ok"} account-note`}>{r.error ?? r.success}</div>;
}

function NameSection({ info }: { info: AccountInfo }) {
  const router = useRouter();
  const [first, setFirst] = useState(info.firstName);
  const [last, setLast] = useState(info.lastName);
  const [res, setRes] = useState<AccountResult | null>(null);
  const [pending, start] = useTransition();
  return (
    <section className="account-section">
      <h4>Vardas</h4>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await updateMyNameAction(first, last);
            setRes(r);
            if (!r.error) router.refresh();
          });
        }}
      >
        <div className="field-grid-2">
          <div className="field">
            <label htmlFor="me-first">Vardas</label>
            <input id="me-first" type="text" value={first} onChange={(e) => setFirst(e.target.value)} required autoComplete="given-name" />
          </div>
          <div className="field">
            <label htmlFor="me-last">Pavardė</label>
            <input id="me-last" type="text" value={last} onChange={(e) => setLast(e.target.value)} autoComplete="family-name" />
          </div>
        </div>
        <div className="account-actions">
          <Note r={res} />
          <button type="submit" className="btn small primary" disabled={pending || (first === info.firstName && last === info.lastName)}>
            Išsaugoti
          </button>
        </div>
      </form>
    </section>
  );
}

function PasswordSection() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [res, setRes] = useState<AccountResult | null>(null);
  const [pending, start] = useTransition();
  return (
    <section className="account-section">
      <h4>Slaptažodis</h4>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (next !== again) return setRes({ error: "Nauji slaptažodžiai nesutampa." });
          start(async () => {
            const r = await changeMyPasswordAction(current, next);
            setRes(r);
            if (!r.error) {
              setCurrent("");
              setNext("");
              setAgain("");
            }
          });
        }}
      >
        <input type="text" autoComplete="username" hidden readOnly />
        <div className="field-grid-3">
          <div className="field">
            <label htmlFor="me-cur">Dabartinis</label>
            <input id="me-cur" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
          </div>
          <div className="field">
            <label htmlFor="me-new">Naujas</label>
            <input id="me-new" type="password" autoComplete="new-password" minLength={8} value={next} onChange={(e) => setNext(e.target.value)} required />
          </div>
          <div className="field">
            <label htmlFor="me-again">Pakartokite</label>
            <input id="me-again" type="password" autoComplete="new-password" minLength={8} value={again} onChange={(e) => setAgain(e.target.value)} required />
          </div>
        </div>
        <div className="account-actions">
          <Note r={res} />
          <button type="submit" className="btn small primary" disabled={pending}>
            Keisti slaptažodį
          </button>
        </div>
      </form>
    </section>
  );
}

function TotpSection({ enabled, onChange }: { enabled: boolean; onChange: () => void }) {
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [disabling, setDisabling] = useState(false);
  const [res, setRes] = useState<AccountResult | null>(null);
  const [pending, start] = useTransition();

  return (
    <section className="account-section">
      <div className="account-row">
        <div>
          <h4>Dviejų žingsnių patvirtinimas (TOTP)</h4>
          <div className="muted small-note">
            Prisijungiant, be slaptažodžio, prašoma kodo iš programėlės (Google Authenticator, Microsoft Authenticator, 1Password…). Neprivaloma.
          </div>
        </div>
        {enabled ? (
          <span className="pill ok">Įjungta</span>
        ) : (
          !setup && (
            <button
              type="button"
              className="btn small"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await startTotpAction();
                  if (r.error || !r.secret || !r.qr) return setRes(r);
                  setRes(null);
                  setSetup({ secret: r.secret, qr: r.qr });
                })
              }
            >
              Įjungti
            </button>
          )
        )}
      </div>

      {setup && !enabled && (
        <form
          className="totp-setup"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const r = await confirmTotpAction(code);
              setRes(r);
              if (!r.error) {
                setSetup(null);
                setCode("");
                onChange();
              }
            });
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={setup.qr} alt="QR kodas autentifikavimo programėlei" width={160} height={160} />
          <div className="totp-steps">
            <ol>
              <li>Programėlėje pasirinkite „Pridėti paskyrą“ ir nuskenuokite QR kodą.</li>
              <li>
                Arba įveskite raktą ranka: <code>{setup.secret}</code>
              </li>
              <li>Įveskite programėlės rodomą 6 skaitmenų kodą:</li>
            </ol>
            <div className="totp-confirm">
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                className="otp-input"
                maxLength={7}
                placeholder="123 456"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                aria-label="Kodas"
                required
              />
              <button type="submit" className="btn small primary" disabled={pending}>
                Patvirtinti
              </button>
              <button type="button" className="btn small" onClick={() => setSetup(null)}>
                Atšaukti
              </button>
            </div>
          </div>
        </form>
      )}

      {enabled &&
        (disabling ? (
          <form
            className="totp-confirm"
            onSubmit={(e) => {
              e.preventDefault();
              start(async () => {
                const r = await disableTotpAction(password);
                setRes(r);
                if (!r.error) {
                  setDisabling(false);
                  setPassword("");
                  onChange();
                }
              });
            }}
          >
            <input type="password" autoComplete="current-password" placeholder="Slaptažodis" value={password} onChange={(e) => setPassword(e.target.value)} required aria-label="Slaptažodis" />
            <button type="submit" className="btn small danger" disabled={pending}>
              Išjungti
            </button>
            <button type="button" className="btn small" onClick={() => setDisabling(false)}>
              Atšaukti
            </button>
          </form>
        ) : (
          <button type="button" className="link-btn account-link" onClick={() => setDisabling(true)}>
            Išjungti dviejų žingsnių patvirtinimą
          </button>
        ))}
      <Note r={res} />
    </section>
  );
}

function PasskeySection({ passkeys, onChange }: { passkeys: AccountInfo["passkeys"]; onChange: () => void }) {
  const [name, setName] = useState("");
  const [res, setRes] = useState<AccountResult | null>(null);
  const [pending, start] = useTransition();
  const supported = typeof window !== "undefined" && "PublicKeyCredential" in window;

  const add = () =>
    start(async () => {
      setRes(null);
      try {
        const options = await passkeyOptionsAction();
        const answer = await startRegistration(options);
        const r = await addPasskeyAction(JSON.stringify(answer), name || guessDevice());
        setRes(r);
        if (!r.error) {
          setName("");
          onChange();
        }
      } catch (err) {
        const n = err instanceof Error ? err.name : "";
        setRes({ error: n === "InvalidStateError" ? "Šis įrenginys jau turi raktą šiai paskyrai." : "Rakto sukūrimas atšauktas arba nepavyko." });
      }
    });

  return (
    <section className="account-section">
      <h4>Passkey (prisijungimas be slaptažodžio)</h4>
      <div className="muted small-note">
        Prisijungimas piršto atspaudu, veidu ar įrenginio PIN kodu. Raktas saugomas jūsų įrenginyje ar slaptažodžių tvarkyklėje.
      </div>
      {passkeys.length > 0 && (
        <ul className="passkey-list">
          {passkeys.map((p) => (
            <li key={p.id}>
              <span>
                <strong>{p.name}</strong>
                <span className="muted small-note">
                  {" "}
                  · pridėtas {when(p.createdAt)}
                  {p.lastUsedAt ? ` · naudotas ${when(p.lastUsedAt)}` : ""}
                </span>
              </span>
              <button
                type="button"
                className="icon-btn"
                aria-label={`Pašalinti „${p.name}“`}
                disabled={pending}
                onClick={() => {
                  if (!confirm(`Pašalinti raktą „${p.name}“?`)) return;
                  start(async () => {
                    setRes(await deletePasskeyAction(p.id));
                    onChange();
                  });
                }}
              >
                <TrashIcon />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="totp-confirm">
        <input type="text" placeholder="Pavadinimas, pvz. „MacBook“" value={name} onChange={(e) => setName(e.target.value)} aria-label="Rakto pavadinimas" />
        <button type="button" className="btn small" onClick={add} disabled={pending || !supported}>
          Pridėti Passkey
        </button>
      </div>
      {!supported && <div className="muted small-note">Ši naršyklė Passkey nepalaiko.</div>}
      <Note r={res} />
    </section>
  );
}

function guessDevice() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad/.test(ua)) return "iPhone / iPad";
  if (/Android/.test(ua)) return "Android";
  if (/Mac OS X/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows";
  return "Passkey";
}
