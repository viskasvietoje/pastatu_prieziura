"use client";

import { useId, useState } from "react";
import { monthInputValue } from "@/lib/unit-invoicing";
import { formatUniqueNumber } from "@/lib/unique-number";
import { StatusPicker } from "@/components/status-picker";
import { OwnerFields } from "@/components/owner-fields";
import type { InvoiceCompany, OptionalService, UnitRow } from "./units-table";

/**
 * The full set of unit fields, shared by the create and edit forms so the
 * two can never drift apart — adding a field here adds it to both.
 */
const eur = (milli: number | null | undefined) => (milli == null ? "" : (milli / 1000).toFixed(2).replace(".", ","));

export function UnitFields({
  defaults,
  rentEnabled = false,
  optionalServices = [],
  invoiceCompanies = [],
}: {
  defaults?: Partial<UnitRow>;
  /** Company lines the unit can be ticked for (e.g. a parking space). */
  optionalServices?: OptionalService[];
  /** Companies writing utilities here: ticks for who writes this unit's invoice. */
  invoiceCompanies?: InvoiceCompany[];
  /** The organisation writes rent invoices: a rented unit gets a „Nuomos kaina“ field. */
  rentEnabled?: boolean;
}) {
  const id = useId();
  const [issue, setIssue] = useState(defaults?.issueInvoice ?? false);
  const [track, setTrack] = useState(defaults?.trackElectricity ?? false);
  const [status, setStatus] = useState<string>(defaults?.occupancyStatus ?? "VACANT");
  const [type, setType] = useState<string>(defaults?.type ?? "RESIDENTIAL");

  return (
    <div className="unit-form">
      <section>
        <h5>Patalpa</h5>
        <div className="uf-grid uf-4">
          <div className="auth-field">
            <label htmlFor={`${id}-projectNumber`}>Projektinis nr.</label>
            <input id={`${id}-projectNumber`} name="projectNumber" type="text" defaultValue={defaults?.projectNumber ?? ""} placeholder="A1-01" />
          </div>
          <div className="auth-field">
            <label htmlFor={`${id}-number`}>Buto nr.</label>
            <input id={`${id}-number`} name="number" type="text" required defaultValue={defaults?.number ?? ""} placeholder="14" />
          </div>
          <div className="auth-field">
            <label htmlFor={`${id}-floor`}>Aukštas</label>
            <input id={`${id}-floor`} name="floor" type="number" required defaultValue={defaults?.floor ?? ""} />
          </div>
          <div className="auth-field">
            <label htmlFor={`${id}-area`}>Plotas, m²</label>
            <input id={`${id}-area`} name="area" type="number" step="0.01" required defaultValue={defaults?.area ?? ""} />
          </div>
        </div>
        <div className="toggle-group uf-seg" role="radiogroup" aria-label="Tipas">
          <label className="toggle-bubble">
            <input type="radio" name="type" value="RESIDENTIAL" defaultChecked={type === "RESIDENTIAL"} onChange={() => setType("RESIDENTIAL")} />
            Gyvenamoji
          </label>
          <label className="toggle-bubble">
            <input type="radio" name="type" value="COMMERCIAL" defaultChecked={type === "COMMERCIAL"} onChange={() => setType("COMMERCIAL")} />
            Komercinė
          </label>
        </div>
      </section>

      <section>
        <h5>Būsena</h5>
        <StatusPicker defaultValue={defaults?.occupancyStatus} onChange={setStatus} />
        <OwnerFields
          tenant={status === "RENTED"}
          afterName={
            rentEnabled && status === "RENTED" ? (
              <div className="auth-field uf-rent">
                <label htmlFor={`${id}-rentPrice`}>Nuomos kaina per mėn., € be PVM</label>
                <input
                  id={`${id}-rentPrice`}
                  name="rentPrice"
                  type="text"
                  inputMode="decimal"
                  placeholder="0,00"
                  defaultValue={eur(defaults?.rentAmountMilli)}
                />
              </div>
            ) : null
          }
          defaults={{
            ownerName: defaults?.ownerName,
            ownerType: defaults?.ownerType,
            ownerCompanyCode: defaults?.ownerCompanyCode,
            ownerVatCode: defaults?.ownerVatCode,
          }}
        />
        <EmailFields
          invoiceEmail={defaults?.invoiceEmail ?? null}
          bccEmails={defaults?.bccEmails ?? []}
          bccCompanies={defaults?.bccCompanies}
          companies={invoiceCompanies}
        />
      </section>

      <section>
        <h5>Sąskaitos ir elektra</h5>
        <div className="uf-switch-row">
          <label className="vat-toggle">
            <input
              name="issueInvoice"
              type="checkbox"
              role="switch"
              checked={issue}
              onChange={(e) => setIssue(e.target.checked)}
            />
            <span className="switch" aria-hidden />
            Rašoma sąskaita
          </label>
          {issue && (
            <div className="uf-inline">
              <label htmlFor={`${id}-invoiceFrom`}>nuo</label>
              <input
                id={`${id}-invoiceFrom`}
                name="invoiceFrom"
                type="month"
                defaultValue={monthInputValue(defaults?.invoiceFromYear, defaults?.invoiceFromMonth)}
                title="Pirmas mėnuo, už kurį rašoma sąskaita (tuščia – neribota)"
              />
              <label htmlFor={`${id}-invoiceTo`}>iki</label>
              <input
                id={`${id}-invoiceTo`}
                name="invoiceTo"
                type="month"
                defaultValue={monthInputValue(defaults?.invoiceToYear, defaults?.invoiceToMonth)}
                title="Paskutinis mėnuo, už kurį rašoma sąskaita (tuščia – neribota)"
              />
            </div>
          )}
        </div>
        {issue && invoiceCompanies.length > 1 && (
          <div className="uf-companies">
            <span className="muted">Sąskaitą rašo:</span>
            {invoiceCompanies.map((c) => {
              const ticked = defaults?.invoiceCompanyIds?.length ? defaults.invoiceCompanyIds.includes(c.id) : c.usual;
              return (
                <label key={c.id} className="uf-check">
                  <input type="hidden" name="invoiceCompanyShown" value={c.id} />
                  <input type="checkbox" name="invoiceCompany" value={c.id} defaultChecked={ticked} />
                  {c.name}
                </label>
              );
            })}
          </div>
        )}
        <div className="uf-switch-row">
          <label className="vat-toggle" title="Rodmenys privalomi kiekvieną mėnesį">
            <input name="trackElectricity" type="checkbox" role="switch" checked={track} onChange={(e) => setTrack(e.target.checked)} />
            <span className="switch" aria-hidden />
            Elektra sekama
          </label>
          <div className="uf-inline" title="ESO objekto numeris — pagal jį atpažįstamos ESO ir Enefit sąskaitų eilutės">
            <label htmlFor={`${id}-objectNumber`}>objekto nr.</label>
            <input id={`${id}-objectNumber`} name="objectNumber" type="text" defaultValue={defaults?.objectNumber ?? ""} />
          </div>
          <div className="uf-inline" title="Elektros skaitiklio nr. (pvz. SAG1030100097421) — užpildomas iš ESO išklotinės">
            <label htmlFor={`${id}-meterNumber`}>skaitiklio nr.</label>
            <input id={`${id}-meterNumber`} name="meterNumber" type="text" defaultValue={defaults?.meterNumber ?? ""} />
          </div>
        </div>
        {optionalServices
          // Premises-only lines (UAB E47): for commercial units only.
          .filter((o) => !o.commercial || type === "COMMERCIAL")
          .map((o) => (
          <div className="uf-switch-row" key={o.service}>
            <input type="hidden" name="optionalService" value={o.service} />
            <label className="vat-toggle">
              <input
                name="service"
                value={o.service}
                type="checkbox"
                role="switch"
                defaultChecked={defaults?.services?.includes(o.service) ?? false}
              />
              <span className="switch" aria-hidden />
              {o.service === "PARKING" ? "Parkavimo vieta" : o.name}
            </label>
            {o.unitPrice && (
              <div className="uf-inline">
                <label htmlFor={`${id}-adminPrice`}>kaina, €/m²</label>
                <input
                  id={`${id}-adminPrice`}
                  name="adminPrice"
                  type="text"
                  inputMode="decimal"
                  defaultValue={defaults?.adminPriceMicro == null ? "" : String(defaults.adminPriceMicro / 1e6).replace(".", ",")}
                />
              </div>
            )}
          </div>
        ))}
      </section>

      <section>
        <h5>Registro duomenys</h5>
        <div className="uf-grid uf-2">
          <div className="auth-field">
            <label htmlFor={`${id}-registryNumber`}>Registro nr.</label>
            <input id={`${id}-registryNumber`} name="registryNumber" type="text" defaultValue={defaults?.registryNumber ?? ""} />
          </div>
          <div className="auth-field">
            <label htmlFor={`${id}-uniqueNumber`}>Unikalus nr.</label>
            <input
              id={`${id}-uniqueNumber`}
              name="uniqueNumber"
              type="text"
              defaultValue={defaults?.uniqueNumber ?? ""}
              placeholder="4400-0000-0000:0000"
              // Copied as 4400493775532330: written as 4400-4937-7553:2330.
              onPaste={(e) => {
                const input = e.currentTarget;
                const v = input.value;
                const next = v.slice(0, input.selectionStart ?? v.length) + e.clipboardData.getData("text") + v.slice(input.selectionEnd ?? v.length);
                const formatted = formatUniqueNumber(next);
                if (formatted === next) return;
                e.preventDefault();
                input.value = formatted;
              }}
              onBlur={(e) => {
                e.currentTarget.value = formatUniqueNumber(e.currentTarget.value);
              }}
            />
          </div>
        </div>
      </section>
    </div>
  );
}

/** Where the unit's invoices are e-mailed: the recipient and any copies (BCC). */
function EmailFields({
  invoiceEmail,
  bccEmails,
  bccCompanies,
  companies,
}: {
  invoiceEmail: string | null;
  bccEmails: string[];
  /** { e-mail: companyId }: copies sent with that company's invoices only. */
  bccCompanies: unknown;
  /** The building's invoicing companies: with two or more, a copy can be limited to one. */
  companies: InvoiceCompany[];
}) {
  const id = useId();
  const [main, setMain] = useState(invoiceEmail ?? "");
  const only = bccCompanies && typeof bccCompanies === "object" ? (bccCompanies as Record<string, unknown>) : {};
  const onlyOf = (e: string) => {
    const c = only[e.trim().toLowerCase()];
    return typeof c === "string" && companies.some((x) => x.id === c) ? c : "";
  };
  // Each copy with a key of its own, so removing one keeps the others' inputs.
  const [copies, setCopies] = useState(() => bccEmails.map((e, i) => ({ key: i, value: e, company: onlyOf(e) })));
  const [next, setNext] = useState(bccEmails.length);

  return (
    <div className="uf-emails">
      <input type="hidden" name="emailsShown" value="1" />
      <div className="auth-field">
        <label htmlFor={`${id}-email`}>El. paštas sąskaitoms</label>
        <div className="uf-email-row">
          <input
            id={`${id}-email`}
            name="invoiceEmail"
            type="text"
            inputMode="email"
            autoComplete="off"
            placeholder="vardas@pastas.lt"
            value={main}
            onChange={(e) => setMain(e.target.value)}
          />
          {main && (
            <button type="button" className="link-btn uf-email-del" aria-label="Ištrinti el. paštą" title="Ištrinti" onClick={() => setMain("")}>
              ×
            </button>
          )}
        </div>
      </div>
      {copies.map((c, i) => (
        <div className="auth-field" key={c.key}>
          <label htmlFor={`${id}-bcc-${c.key}`}>Kopija (BCC)</label>
          <div className="uf-email-row">
            <input
              id={`${id}-bcc-${c.key}`}
              name="bccEmail"
              type="text"
              inputMode="email"
              autoComplete="off"
              placeholder="vardas@pastas.lt"
              value={c.value}
              autoFocus={c.key >= bccEmails.length && i === copies.length - 1}
              onChange={(e) => setCopies((xs) => xs.map((x) => (x.key === c.key ? { ...x, value: e.target.value } : x)))}
            />
            {companies.length > 1 && (
              <select
                name="bccCompany"
                className="uf-bcc-company"
                aria-label="Kurių įmonių sąskaitoms"
                title="Kurių įmonių sąskaitoms siųsti šią kopiją"
                value={c.company}
                onChange={(e) => setCopies((xs) => xs.map((x) => (x.key === c.key ? { ...x, company: e.target.value } : x)))}
              >
                <option value="">Visoms įmonėms</option>
                {companies.map((x) => (
                  <option key={x.id} value={x.id}>
                    Tik {x.name}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              className="link-btn uf-email-del"
              aria-label="Ištrinti kopiją"
              title="Ištrinti"
              onClick={() => setCopies((xs) => xs.filter((x) => x.key !== c.key))}
            >
              ×
            </button>
          </div>
        </div>
      ))}
      <button
        type="button"
        className="btn small uf-email-add"
        onClick={() => {
          setCopies((xs) => [...xs, { key: next, value: "", company: "" }]);
          setNext((n) => n + 1);
        }}
      >
        + Kopija (BCC)
      </button>
    </div>
  );
}
