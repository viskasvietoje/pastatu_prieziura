"use client";

import { tabFill } from "@/lib/tab-fill";
import { useEffect, useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { addPaymentAction } from "@/lib/actions/finance-actions";
import { CloseIcon } from "@/components/icons";
import type { UnitFinance } from "@/lib/finance";

const naturalCompare = (a: string, b: string) => a.localeCompare(b, "lt", { numeric: true, sensitivity: "base" });
const unitLabel = (u: UnitFinance) => u.projectNumber ?? `Butas ${u.number}`;
const todayIso = () => {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Vilnius" }).format(new Date());
  return p; // YYYY-MM-DD
};

/** Whoever owned or rented the unit in that month (its account covers the month). */
export function payerFor(unit: UnitFinance | undefined, date: string): string {
  if (!unit) return "";
  const month = date.slice(0, 7);
  const a = unit.accounts.find((x) => (!x.from || x.from <= month) && (!x.to || x.to >= month));
  return a?.name ?? unit.ownerName ?? "";
}

/**
 * A payment entered by hand (cash, or paid into another account). Opened from
 * the finance page (choose the unit) or from a unit's statement (unit fixed).
 */
export function PaymentDialog({
  buildingId,
  companyId,
  companyName,
  units,
  unitId: fixedUnitId,
  kind: defaultKind = "UTILITIES",
  rentEnabled = false,
  onClose,
}: {
  buildingId: string;
  companyId: string;
  companyName: string;
  units: UnitFinance[];
  unitId?: string;
  kind?: "UTILITIES" | "RENT";
  rentEnabled?: boolean;
  onClose: () => void;
}) {
  const id = useId();
  const router = useRouter();
  const [unitId, setUnitId] = useState(fixedUnitId ?? "");
  const [date, setDate] = useState(todayIso());
  const [amount, setAmount] = useState("");
  const [payer, setPayer] = useState("");
  const [note, setNote] = useState("");
  const [kind, setKind] = useState<"UTILITIES" | "RENT">(defaultKind);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const sorted = [...units].sort((a, b) => naturalCompare(unitLabel(a), unitLabel(b)));
  const unit = units.find((u) => u.id === unitId);
  const autoPayer = payerFor(unit, date);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const r = await addPaymentAction({ buildingId, companyId, unitId, date, amount, payer, note, kind });
      if (r.error) {
        setError(r.error);
        return;
      }
      router.refresh();
      onClose();
    });
  }

  return (
    <div
      className="modal-backdrop payment-backdrop"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <form
        className="modal payment-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        onClick={(e) => e.stopPropagation()}
        onSubmit={submit}
      >
        <div className="modal-head">
          <div>
            <h3 id={`${id}-title`}>Naujas mokėjimas</h3>
            <div className="muted">
              {companyName}
              {fixedUnitId && unit ? ` · ${unitLabel(unit)}` : ""}
            </div>
          </div>
          <button type="button" className="link-btn" onClick={onClose} aria-label="Uždaryti">
            <CloseIcon />
          </button>
        </div>

        {error && <div className="auth-error">{error}</div>}

        <div className="unit-form">
          <div className="uf-grid uf-pay">
            {!fixedUnitId && (
              <div className="auth-field">
                <label htmlFor={`${id}-unit`}>Butas</label>
                <select id={`${id}-unit`} value={unitId} onChange={(e) => setUnitId(e.target.value)} required autoFocus>
                  <option value="">Pasirinkite…</option>
                  {sorted.map((u) => (
                    <option key={u.id} value={u.id}>
                      {unitLabel(u)}
                      {u.ownerName ? ` — ${u.ownerName}` : ""}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="auth-field">
              <label htmlFor={`${id}-date`}>Data</label>
              <input id={`${id}-date`} type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value)} required />
            </div>
            <div className="auth-field">
              <label htmlFor={`${id}-amount`}>Suma, €</label>
              <input
                id={`${id}-amount`}
                type="text"
                inputMode="decimal"
                placeholder="0,00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                required
                autoFocus={!!fixedUnitId}
              />
            </div>
          </div>
          <div className="uf-grid uf-2">
            <div className="auth-field">
              <label htmlFor={`${id}-payer`}>Mokėtojas</label>
              <input
                id={`${id}-payer`}
                type="text"
                value={payer}
                placeholder={autoPayer || "pagal butą"}
                title={autoPayer ? "Tab — įrašyti siūlomą" : undefined}
                onChange={(e) => setPayer(e.target.value)}
                onKeyDown={tabFill(autoPayer, setPayer)}
              />
            </div>
            <div className="auth-field">
              <label htmlFor={`${id}-note`}>Pastaba</label>
              <input id={`${id}-note`} type="text" value={note} placeholder="pvz. grynais" onChange={(e) => setNote(e.target.value)} list={`${id}-notes`} />
              <datalist id={`${id}-notes`}>
                <option value="Grynais" />
                <option value="Į kitą sąskaitą" />
              </datalist>
            </div>
          </div>
          {rentEnabled && (
            <div className="auth-field pay-kind">
              <span className="rent-label">Už ką sumokėta</span>
              <div className="toggle-group uf-seg" role="radiogroup" aria-label="Už ką sumokėta">
                <label className="toggle-bubble">
                  <input type="radio" name={`${id}-kind`} checked={kind === "UTILITIES"} onChange={() => setKind("UTILITIES")} />
                  Komunalinės
                </label>
                <label className="toggle-bubble">
                  <input type="radio" name={`${id}-kind`} checked={kind === "RENT"} onChange={() => setKind("RENT")} />
                  Nuoma
                </label>
              </div>
            </div>
          )}
          <p className="muted small-note">
            Mokėtojas nustatomas pagal butą ir datą{autoPayer ? ` (${autoPayer})` : ""}; įrašykite, jei mokėjo kitas asmuo.
          </p>
        </div>

        <div className="uf-actions">
          <button type="button" className="btn" onClick={onClose}>
            Atšaukti
          </button>
          <button type="submit" className="btn primary" disabled={pending || !unitId || !amount.trim()}>
            {pending ? "Saugoma…" : "Įrašyti mokėjimą"}
          </button>
        </div>
      </form>
    </div>
  );
}
