"use client";

import { useEffect, useId, useState, useTransition } from "react";
import { CloseIcon } from "@/components/icons";
import type { InvoiceKind, RentTerms } from "@/lib/invoicing/compute";
import { numberingAction, saveNumberingAction, saveRentTermsAction, type SeriesInfo, type UtilitiesSetup } from "@/lib/actions/invoicing-actions";

const parseEur = (v: string) => {
  const n = Number(v.replace(/\s/g, "").replace(",", "."));
  return v.trim() && Number.isFinite(n) ? Math.round(n * 1000) : null;
};
const eur = (milli: number | null) => (milli === null ? "" : (milli / 1000).toFixed(2).replace(".", ","));
const fmt = (milli: number) => new Intl.NumberFormat("lt-LT", { style: "currency", currency: "EUR" }).format(milli / 1000);

function useEscape(onClose: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
}

/** A unit's rent terms: tenant (with company details), monthly price, VAT 0 / 21 %, months. */
export function RentDialog({
  buildingId,
  companyId,
  unitId,
  code,
  terms,
  onClose,
  onSaved,
}: {
  buildingId: string;
  companyId: string;
  unitId: string;
  code: string;
  terms: RentTerms;
  onClose: () => void;
  onSaved: () => void;
}) {
  const id = useId();
  useEscape(onClose);
  const [t, setT] = useState(terms);
  const [amount, setAmount] = useState(eur(terms.amountMilli));
  const [bcc, setBcc] = useState(terms.bccEmails.join(", "));
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const set = <K extends keyof RentTerms>(k: K, v: RentTerms[K]) => setT((x) => ({ ...x, [k]: v }));
  const company = t.payerType === "COMPANY";
  const milli = parseEur(amount);
  const vat = milli !== null ? Math.round((milli * t.vatRate) / 100 / 10) * 10 : null;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const { id: _id, ...rest } = t;
      void _id;
      const r = await saveRentTermsAction(
        { buildingId, companyId, unitId },
        { ...rest, amountMilli: milli, bccEmails: bcc.split(/[,;\s]+/).filter(Boolean) }
      );
      if (r.error) setError(r.error);
      else onSaved();
    });
  }

  return (
    <div className="modal-backdrop payment-backdrop" onClick={onClose}>
      <form className="modal payment-modal rent-modal" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="modal-head">
          <div>
            <h3 id={`${id}-title`}>Nuomos sąlygos · {code}</h3>
            <div className="muted">Kas mėnesį rašoma nuomos sąskaita</div>
          </div>
          <button type="button" className="link-btn" onClick={onClose} aria-label="Uždaryti">
            <CloseIcon />
          </button>
        </div>
        {error && <div className="auth-error">{error}</div>}

        <div className="unit-form">
          <div className="rent-section">Nuomininkas</div>
          <div className="uf-owner">
            <div className="auth-field">
              <label htmlFor={`${id}-payer`}>{company ? "Įmonės pavadinimas" : "Vardas, pavardė"}</label>
              <input id={`${id}-payer`} type="text" value={t.payerName} onChange={(e) => set("payerName", e.target.value)} required autoFocus />
            </div>
            <div className="toggle-group uf-seg" role="radiogroup" aria-label="Nuomininko tipas">
              <label className="toggle-bubble">
                <input type="radio" name={`${id}-type`} checked={!company} onChange={() => set("payerType", "INDIVIDUAL")} />
                Fizinis
              </label>
              <label className="toggle-bubble">
                <input type="radio" name={`${id}-type`} checked={company} onChange={() => set("payerType", "COMPANY")} />
                Juridinis
              </label>
            </div>
          </div>
          {company && (
            <div className="uf-grid uf-2 rent-company">
              <div className="auth-field">
                <label htmlFor={`${id}-code`}>Įmonės kodas</label>
                <input id={`${id}-code`} type="text" value={t.payerCode ?? ""} onChange={(e) => set("payerCode", e.target.value)} />
              </div>
              <div className="auth-field">
                <label htmlFor={`${id}-vat`}>PVM mokėtojo kodas</label>
                <input id={`${id}-vat`} type="text" value={t.payerVatCode ?? ""} onChange={(e) => set("payerVatCode", e.target.value)} />
              </div>
              <div className="auth-field rent-wide">
                <label htmlFor={`${id}-addr`}>Adresas</label>
                <input id={`${id}-addr`} type="text" value={t.payerAddress ?? ""} onChange={(e) => set("payerAddress", e.target.value)} />
              </div>
            </div>
          )}
          <div className="uf-grid uf-2">
            <div className="auth-field">
              <label htmlFor={`${id}-email`}>El. paštas sąskaitoms</label>
              <input id={`${id}-email`} type="text" inputMode="email" value={t.invoiceEmail ?? ""} onChange={(e) => set("invoiceEmail", e.target.value)} />
            </div>
            <div className="auth-field">
              <label htmlFor={`${id}-bcc`}>Kopija (BCC)</label>
              <input id={`${id}-bcc`} type="text" inputMode="email" value={bcc} onChange={(e) => setBcc(e.target.value)} placeholder="nebūtina" />
            </div>
          </div>

          <div className="rent-section">Sąskaita</div>
          <div className="uf-grid uf-2">
            <div className="auth-field">
              <label htmlFor={`${id}-name`}>Eilutė sąskaitoje</label>
              <input id={`${id}-name`} type="text" value={t.name} onChange={(e) => set("name", e.target.value)} required />
            </div>
            <div className="auth-field">
              <label htmlFor={`${id}-amount`}>Kaina per mėn. be PVM, €</label>
              <input id={`${id}-amount`} type="text" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" required />
            </div>
          </div>
          <div className="uf-grid uf-2">
            <div className="auth-field">
              <span className="rent-label">PVM</span>
              <div className="toggle-group uf-seg" role="radiogroup" aria-label="PVM">
                {[0, 21].map((r) => (
                  <label key={r} className="toggle-bubble">
                    <input type="radio" name={`${id}-vatrate`} checked={t.vatRate === r} onChange={() => set("vatRate", r)} />
                    {r} %
                  </label>
                ))}
              </div>
            </div>
            <div className="auth-field">
              <span className="rent-label">Viso su PVM</span>
              <strong className="rent-total">{milli !== null && vat !== null ? fmt(milli + vat) : "—"}</strong>
            </div>
          </div>
          <div className="uf-grid uf-2">
            <div className="auth-field">
              <label htmlFor={`${id}-from`}>Nuo mėnesio</label>
              <input id={`${id}-from`} type="month" value={t.fromMonth ?? ""} onChange={(e) => set("fromMonth", e.target.value || null)} />
            </div>
            <div className="auth-field">
              <label htmlFor={`${id}-to`}>Iki mėnesio</label>
              <input id={`${id}-to`} type="month" value={t.toMonth ?? ""} onChange={(e) => set("toMonth", e.target.value || null)} />
            </div>
          </div>
          <label className="rent-active">
            <input type="checkbox" checked={t.active} onChange={(e) => set("active", e.target.checked)} /> Rašyti nuomos sąskaitas
          </label>
        </div>

        <div className="uf-actions">
          <button type="button" className="btn" onClick={onClose}>
            Atšaukti
          </button>
          <button type="submit" className="btn primary" disabled={pending}>
            {pending ? "Saugoma…" : "Išsaugoti"}
          </button>
        </div>
      </form>
    </div>
  );
}

/**
 * Where numbering goes on: per series the last number already used (carried
 * over from the old system / set by hand); for rent also the two series.
 */
export function NumberingDialog({
  buildingId,
  companyId,
  companyName,
  kind,
  canManage,
  onClose,
  onSaved,
}: {
  buildingId: string;
  companyId: string;
  companyName: string;
  kind: InvoiceKind;
  canManage: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const id = useId();
  useEscape(onClose);
  const [series, setSeries] = useState<SeriesInfo[] | null>(null);
  const [last, setLast] = useState<Record<string, string>>({});
  const [noVat, setNoVat] = useState("");
  const [withVat, setWithVat] = useState("");
  const [util, setUtil] = useState<UtilitiesSetup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const rent = kind === "RENT";

  useEffect(() => {
    void numberingAction({ buildingId, companyId, kind }).then((r) => {
      if (r.error) return setError(r.error);
      setSeries(r.series ?? []);
      setLast(Object.fromEntries((r.series ?? []).map((s) => [s.series, s.carried === null ? "" : String(s.carried)])));
      setNoVat(r.rentSeriesNoVat ?? "");
      setWithVat(r.rentSeriesVat ?? "");
      setUtil(r.utilities ?? null);
    });
  }, [buildingId, companyId, kind]);

  // Rent series typed now but not saved yet also get a number field.
  const names = [
    ...new Set(
      (rent ? [noVat, withVat] : util ? [util.seriesRented ?? "", util.seriesSold ?? ""] : (series ?? []).map((s) => s.series))
        .map((x) => x.trim().toUpperCase())
        .filter(Boolean),
    ),
  ];
  const info = (n: string) => series?.find((s) => s.series === n) ?? { series: n, written: null, carried: null };
  const next = (n: string) => {
    const typed = last[n]?.trim() ? Number(last[n]) : null;
    return Math.max(info(n).written ?? 0, Number.isFinite(typed) && typed !== null ? typed : 0) + 1;
  };

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const out: Record<string, number | null> = {};
    for (const n of names) {
      const v = (last[n] ?? "").trim();
      if (v && !/^\d+$/.test(v)) return setError(`${n}: numeris — tik skaitmenys.`);
      out[n] = v ? Number(v) : null;
    }
    startTransition(async () => {
      const r = await saveNumberingAction({ buildingId, companyId, kind }, rent ? { last: out, rentSeriesNoVat: noVat, rentSeriesVat: withVat } : { last: out, utilities: util ?? undefined });
      if (r.error) setError(r.error);
      else onSaved();
    });
  }

  return (
    <div className="modal-backdrop payment-backdrop" onClick={onClose}>
      <form className="modal payment-modal rent-modal" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="modal-head">
          <div>
            <h3 id={`${id}-title`}>Numeracija{rent ? " · nuoma" : ""}</h3>
            <div className="muted">{companyName}</div>
          </div>
          <button type="button" className="link-btn" onClick={onClose} aria-label="Uždaryti">
            <CloseIcon />
          </button>
        </div>
        {error && <div className="auth-error">{error}</div>}
        {!series && !error && <div className="muted" style={{ padding: "8px 0" }}>Kraunama…</div>}
        {series && (
          <div className="unit-form">
            {rent && (
              <div className="uf-grid uf-2">
                <div className="auth-field">
                  <label htmlFor={`${id}-s0`}>Serija, 0 % PVM</label>
                  <input id={`${id}-s0`} type="text" value={noVat} onChange={(e) => setNoVat(e.target.value.toUpperCase())} placeholder="nenustatyta" disabled={!canManage} />
                </div>
                <div className="auth-field">
                  <label htmlFor={`${id}-s21`}>Serija, 21 % PVM</label>
                  <input id={`${id}-s21`} type="text" value={withVat} onChange={(e) => setWithVat(e.target.value.toUpperCase())} placeholder="nenustatyta" disabled={!canManage} />
                </div>
              </div>
            )}
            {!rent && util && (
              <>
                <div className="uf-grid uf-4">
                  <div className="auth-field">
                    <label htmlFor={`${id}-sr`}>Serija, nuomojami</label>
                    <input id={`${id}-sr`} type="text" value={util.seriesRented ?? ""} onChange={(e) => setUtil({ ...util, seriesRented: e.target.value.toUpperCase() })} placeholder="nenustatyta" disabled={!canManage} />
                  </div>
                  <div className="auth-field">
                    <label htmlFor={`${id}-vr`}>PVM, nuomojami</label>
                    <select id={`${id}-vr`} value={util.vatRented ?? ""} onChange={(e) => setUtil({ ...util, vatRented: e.target.value === "" ? null : Number(e.target.value) })} disabled={!canManage}>
                      <option value="">—</option>
                      <option value="0">0 %</option>
                      <option value="21">21 %</option>
                    </select>
                  </div>
                  <div className="auth-field">
                    <label htmlFor={`${id}-ss`}>Serija, parduoti</label>
                    <input id={`${id}-ss`} type="text" value={util.seriesSold ?? ""} onChange={(e) => setUtil({ ...util, seriesSold: e.target.value.toUpperCase() })} placeholder="nenustatyta" disabled={!canManage} />
                  </div>
                  <div className="auth-field">
                    <label htmlFor={`${id}-vs`}>PVM, parduoti</label>
                    <select id={`${id}-vs`} value={util.vatSold ?? ""} onChange={(e) => setUtil({ ...util, vatSold: e.target.value === "" ? null : Number(e.target.value) })} disabled={!canManage}>
                      <option value="">—</option>
                      <option value="0">0 %</option>
                      <option value="21">21 %</option>
                    </select>
                  </div>
                </div>
                <label className="uf-check">
                  <input type="checkbox" checked={util.onlyTicked} onChange={(e) => setUtil({ ...util, onlyTicked: e.target.checked })} disabled={!canManage} />
                  Rašo tik butams, kuriems ši įmonė pažymėta („Patalpos“ → „Sąskaitą rašo“)
                </label>
              </>
            )}
            {names.length === 0 && <p className="muted small-note">Serijų dar nėra.</p>}
            {names.length > 0 && (
              <table className="ledger-table numbering-table">
                <thead>
                  <tr>
                    <th>Serija</th>
                    <th className="num">Paskutinė įrašyta</th>
                    <th>Paskutinis panaudotas numeris</th>
                    <th className="num">Kita sąskaita</th>
                  </tr>
                </thead>
                <tbody>
                  {names.map((n) => (
                    <tr key={n}>
                      <td>
                        <strong>{n}</strong>
                      </td>
                      <td className="num">{info(n).written ?? <span className="muted">—</span>}</td>
                      <td>
                        <input
                          type="text"
                          inputMode="numeric"
                          aria-label={`${n} paskutinis numeris`}
                          value={last[n] ?? ""}
                          placeholder={info(n).written !== null ? String(info(n).written) : rent ? "0" : "—"}
                          onChange={(e) => setLast((m) => ({ ...m, [n]: e.target.value }))}
                          disabled={!canManage}
                        />
                      </td>
                      <td className="num">
                        <strong>
                          {n} - {next(n)}
                        </strong>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="muted small-note">
              Kita sąskaita gauna didesnį iš „Paskutinė įrašyta“ ir „Paskutinis panaudotas numeris“ + 1. Įrašykite paskutinį senoje sistemoje
              išsiųstos sąskaitos numerį — numeracija tęsis nuo jo.{rent ? " Nuomos serijos pradedamos nuo 1." : ""}
            </p>
          </div>
        )}
        <div className="uf-actions">
          <button type="button" className="btn" onClick={onClose}>
            {canManage ? "Atšaukti" : "Uždaryti"}
          </button>
          {canManage && (
            <button type="submit" className="btn primary" disabled={pending || !series}>
              {pending ? "Saugoma…" : "Išsaugoti"}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
