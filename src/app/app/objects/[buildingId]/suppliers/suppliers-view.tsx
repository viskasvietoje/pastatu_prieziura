"use client";

import { useActionState, useEffect, useMemo, useState } from "react";
import type { Supplier } from "@prisma/client";
import { CloseIcon } from "@/components/icons";
import { MONTHS_LT } from "@/lib/readings";
import { QUANTITY_UNIT, SUPPLIERS } from "@/lib/suppliers";
import {
  deleteSupplierInvoiceAction,
  saveSupplierInvoiceAction,
  uploadSupplierPdfAction,
  type SupplierActionResult,
} from "@/lib/actions/supplier-invoice-actions";

export type SupplierInvoiceRow = {
  id: string;
  supplier: Supplier;
  year: number;
  month: number;
  number: string | null;
  issueDate: string | null;
  netMilli: number;
  vatMilli: number;
  totalMilli: number;
  powerFeeNetMilli: number | null;
  kwh: number | null;
  quantity: number | null;
  note: string | null;
  hasPdf: boolean;
};

type Mode = "month" | "quarter" | "year";
type Sum = { net: number; vat: number; total: number; count: number };
type Period = { key: string; label: string; year: number; month: number | null; cells: Map<Supplier, Sum>; all: Sum };

const eurFmt = new Intl.NumberFormat("lt-LT", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const eur = (milli: number) => eurFmt.format(milli / 1000);
const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;
const QUARTERS = ["I", "II", "III", "IV"];
const empty = (): Sum => ({ net: 0, vat: 0, total: 0, count: 0 });
const add = (s: Sum, i: { netMilli: number; vatMilli: number; totalMilli: number }) => {
  s.net += i.netMilli;
  s.vat += i.vatMilli;
  s.total += i.totalMilli;
  s.count += 1;
};

function periods(invoices: SupplierInvoiceRow[], mode: Mode, last: { year: number; month: number }): Period[] {
  const k = (y: number, m: number) => y * 12 + m - 1;
  const top = Math.max(k(last.year, last.month), ...invoices.map((i) => k(i.year, i.month)));
  const bottom = invoices.length ? Math.min(...invoices.map((i) => k(i.year, i.month))) : top - 11;
  const map = new Map<string, Period>();
  for (let x = top; x >= bottom; x--) {
    const year = Math.floor(x / 12);
    const month = (x % 12) + 1;
    const q = Math.floor((month - 1) / 3);
    const key = mode === "month" ? ym(year, month) : mode === "quarter" ? `${year}-Q${q + 1}` : String(year);
    if (map.has(key)) continue;
    const label = mode === "month" ? `${MONTHS_LT[month - 1]} ${year}` : mode === "quarter" ? `${year} m. ${QUARTERS[q]} ketv.` : `${year} m.`;
    map.set(key, { key, label, year, month: mode === "month" ? month : null, cells: new Map(), all: empty() });
  }
  for (const i of invoices) {
    const q = Math.floor((i.month - 1) / 3);
    const key = mode === "month" ? ym(i.year, i.month) : mode === "quarter" ? `${i.year}-Q${q + 1}` : String(i.year);
    const p = map.get(key);
    if (!p) continue;
    if (!p.cells.has(i.supplier)) p.cells.set(i.supplier, empty());
    add(p.cells.get(i.supplier)!, i);
    add(p.all, i);
  }
  return [...map.values()];
}

function Amounts({ s }: { s: Sum }) {
  return (
    <>
      <strong>{eur(s.total)}</strong>
      <div className="supplier-split">
        be PVM {eur(s.net)} · PVM {eur(s.vat)}
      </div>
    </>
  );
}

export function SuppliersView({
  buildingId,
  invoices,
  electricity,
  lastMonth,
  canEdit,
}: {
  buildingId: string;
  invoices: SupplierInvoiceRow[];
  electricity: Array<{ year: number; month: number; priceMicro: number }>;
  lastMonth: { year: number; month: number };
  canEdit: boolean;
}) {
  const [mode, setMode] = useState<Mode>("month");
  const [editing, setEditing] = useState<{ invoice: SupplierInvoiceRow | null; supplier: Supplier; period: string } | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [messages, setMessages] = useState<SupplierActionResult[]>([]);

  const rows = useMemo(() => periods(invoices, mode, lastMonth), [invoices, mode, lastMonth]);
  const byMonth = useMemo(() => new Map(invoices.map((i) => [`${i.supplier}|${ym(i.year, i.month)}`, i])), [invoices]);
  const price = useMemo(() => new Map(electricity.map((e) => [ym(e.year, e.month), e.priceMicro])), [electricity]);
  const grand = useMemo(() => {
    const s = { all: empty(), cells: new Map(SUPPLIERS.map((x) => [x.id, empty()])) };
    for (const i of invoices) {
      add(s.all, i);
      add(s.cells.get(i.supplier)!, i);
    }
    return s;
  }, [invoices]);

  async function onFiles(files: FileList | null) {
    if (!files?.length) return;
    const results: SupplierActionResult[] = [];
    for (const file of Array.from(files)) {
      setUploading(file.name);
      const fd = new FormData();
      fd.append("pdf", file);
      try {
        results.push(await uploadSupplierPdfAction(buildingId, fd));
      } catch {
        results.push({ error: `${file.name}: nepavyko įkelti.` });
      }
    }
    setUploading(null);
    setMessages(results);
  }

  return (
    <div className="panel">
      <div className="panel-title">
        <div>
          <h3>Tiekėjų sąskaitos</h3>
          <span className="muted">
            Sumos be PVM, PVM ir su PVM. Visų keturių tiekėjų PDF nuskaitomi automatiškai; ESO išklotinė patikrinama pagal ESO sąskaitą.
            Įkėlus abi elektros sąskaitas, apskaičiuojamas mėnesio elektros tarifas.
          </span>
        </div>
        {canEdit && (
          <div className="supplier-actions">
            <label className={`btn${uploading ? " disabled" : ""}`}>
              {uploading ? `Skaitoma: ${uploading}…` : "Įkelti PDF"}
              <input
                type="file"
                accept="application/pdf,.pdf"
                multiple
                hidden
                disabled={uploading !== null}
                onChange={(e) => {
                  void onFiles(e.target.files);
                  e.target.value = "";
                }}
              />
            </label>
            <button
              type="button"
              className="btn primary"
              onClick={() => setEditing({ invoice: null, supplier: "MIESTO_GIJOS", period: ym(lastMonth.year, lastMonth.month) })}
            >
              Nauja sąskaita
            </button>
          </div>
        )}
      </div>

      {messages.length > 0 && (
        <div className="tariff-messages">
          {messages.flatMap((m, i) =>
            [
              m.error && <div key={`${i}e`} className="notice error">{m.error}</div>,
              m.success && <div key={`${i}s`} className="notice success">{m.success}</div>,
              m.warning && <div key={`${i}w`} className="notice warn">{m.warning}</div>,
            ].filter(Boolean)
          )}
        </div>
      )}

      <div className="supplier-modes toggle-group">
        {(
          [
            ["month", "Mėnesiai"],
            ["quarter", "Ketvirčiai"],
            ["year", "Metai"],
          ] as const
        ).map(([m, l]) => (
          <label key={m} className="toggle-bubble">
            <input type="radio" name="supplier-mode" checked={mode === m} onChange={() => setMode(m)} />
            {l}
          </label>
        ))}
      </div>

      <div className="scroll">
        <table className="tariffs-table supplier-table">
          <thead>
            <tr>
              <th>Laikotarpis</th>
              {SUPPLIERS.map((s) => (
                <th key={s.id} className="num">
                  {s.name}
                  <div className="th-unit">{s.what}</div>
                </th>
              ))}
              <th className="num">
                Iš viso
                <div className="th-unit">su PVM</div>
              </th>
              {mode === "month" && (
                <th className="num">
                  Elektra
                  <div className="th-unit">€/kWh be PVM</div>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.key}>
                <td>
                  <strong>{p.label}</strong>
                </td>
                {SUPPLIERS.map((s) => {
                  const sum = p.cells.get(s.id);
                  const inv = p.month !== null ? byMonth.get(`${s.id}|${ym(p.year, p.month)}`) : undefined;
                  const open =
                    p.month !== null && (inv || canEdit)
                      ? () => setEditing({ invoice: inv ?? null, supplier: s.id, period: ym(p.year, p.month!) })
                      : undefined;
                  return (
                    <td
                      key={s.id}
                      className={`num${open ? " clickable-cell" : ""}`}
                      onClick={open}
                      title={inv ? [inv.number, inv.note].filter(Boolean).join(" · ") || undefined : undefined}
                    >
                      {sum ? <Amounts s={sum} /> : <span className="muted">{open && canEdit ? "+" : "—"}</span>}
                      {inv?.powerFeeNetMilli != null && (
                        <div className="supplier-split">
                          dedamoji {eur(inv.powerFeeNetMilli)}
                          {inv.kwh !== null ? ` · ${inv.kwh.toLocaleString("lt-LT")} kWh` : ""}
                        </div>
                      )}
                      {inv?.quantity != null && (
                        <div className="supplier-split">
                          {inv.quantity.toLocaleString("lt-LT", { maximumFractionDigits: 3 })} {QUANTITY_UNIT[inv.supplier]}
                        </div>
                      )}
                      {inv?.note?.includes("lapo") && <div className="supplier-split">iš lapo</div>}
                    </td>
                  );
                })}
                <td className="num">{p.all.count ? <Amounts s={p.all} /> : <span className="muted">—</span>}</td>
                {mode === "month" && (
                  <td className="num">
                    {price.has(p.key) ? (
                      (price.get(p.key)! / 1e6).toLocaleString("lt-LT", { minimumFractionDigits: 3 })
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
          {invoices.length > 0 && (
            <tfoot>
              <tr>
                <td>
                  <strong>Iš viso</strong>
                </td>
                {SUPPLIERS.map((s) => {
                  const sum = grand.cells.get(s.id)!;
                  return <td key={s.id} className="num">{sum.count ? <Amounts s={sum} /> : <span className="muted">—</span>}</td>;
                })}
                <td className="num">
                  <Amounts s={grand.all} />
                </td>
                {mode === "month" && <td />}
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {editing && (
        <InvoiceDialog
          key={`${editing.invoice?.id ?? "new"}|${editing.supplier}|${editing.period}`}
          buildingId={buildingId}
          invoice={editing.invoice}
          supplier={editing.supplier}
          period={editing.period}
          canEdit={canEdit}
          onClose={() => setEditing(null)}
          onDone={(r) => {
            setMessages([r]);
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

const money = (milli: number | null | undefined) => (milli == null ? "" : (milli / 1000).toFixed(2).replace(".", ","));

function InvoiceDialog({
  buildingId,
  invoice,
  supplier: initialSupplier,
  period,
  canEdit,
  onClose,
  onDone,
}: {
  buildingId: string;
  invoice: SupplierInvoiceRow | null;
  supplier: Supplier;
  period: string;
  canEdit: boolean;
  onClose: () => void;
  onDone: (r: SupplierActionResult) => void;
}) {
  const [state, action, pending] = useActionState(saveSupplierInvoiceAction.bind(null, buildingId, invoice?.id ?? null), {});
  const [supplier, setSupplier] = useState<Supplier>(invoice?.supplier ?? initialSupplier);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  useEffect(() => {
    if (state.success) onDone(state);
  }, [state, onDone]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function remove() {
    if (!invoice || !confirm("Ištrinti šią sąskaitą?")) return;
    setDeleting(true);
    const r = await deleteSupplierInvoiceAction(buildingId, invoice.id);
    setDeleting(false);
    if (r.error) setDeleteError(r.error);
    else onDone(r);
  }

  const ro = !canEdit;
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal tariff-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{invoice ? "Tiekėjo sąskaita" : "Nauja tiekėjo sąskaita"}</h3>
          <button type="button" className="link-btn" onClick={onClose} aria-label="Uždaryti">
            <CloseIcon />
          </button>
        </div>
        <form action={action}>
          <div className="field-grid-2">
            <div className="field">
              <label htmlFor="si-supplier">Tiekėjas</label>
              <select id="si-supplier" name="supplier" value={supplier} onChange={(e) => setSupplier(e.target.value as Supplier)} disabled={ro}>
                {SUPPLIERS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} – {s.what}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="si-period">Laikotarpis (už kurį mėnesį)</label>
              <input id="si-period" name="period" type="month" defaultValue={invoice ? ym(invoice.year, invoice.month) : period} required readOnly={ro} />
            </div>
            <div className="field">
              <label htmlFor="si-number">Sąskaitos nr.</label>
              <input id="si-number" name="number" defaultValue={invoice?.number ?? ""} readOnly={ro} />
            </div>
            <div className="field">
              <label htmlFor="si-issue">Išrašymo data</label>
              <input id="si-issue" name="issueDate" type="date" defaultValue={invoice?.issueDate ?? ""} readOnly={ro} />
            </div>
            <div className="field">
              <label htmlFor="si-net">Suma be PVM, €</label>
              <input id="si-net" name="net" inputMode="decimal" defaultValue={money(invoice?.netMilli)} readOnly={ro} />
            </div>
            <div className="field">
              <label htmlFor="si-vat">PVM, €</label>
              <input id="si-vat" name="vat" inputMode="decimal" defaultValue={money(invoice?.vatMilli)} readOnly={ro} />
            </div>
            <div className="field">
              <label htmlFor="si-total">Suma su PVM, €</label>
              <input id="si-total" name="total" inputMode="decimal" defaultValue={money(invoice?.totalMilli)} readOnly={ro} />
            </div>
            {supplier === "ESO" && (
              <div className="field">
                <label htmlFor="si-fee">Galios dedamoji be PVM, €</label>
                <input id="si-fee" name="powerFee" inputMode="decimal" defaultValue={money(invoice?.powerFeeNetMilli)} readOnly={ro} />
              </div>
            )}
            {(supplier === "ESO" || supplier === "ENEFIT") && (
              <div className="field">
                <label htmlFor="si-kwh">{supplier === "ESO" ? "Persiųsta kWh (visi objektai)" : "Tiekta kWh"}</label>
                <input id="si-kwh" name="kwh" inputMode="numeric" defaultValue={invoice?.kwh ?? ""} readOnly={ro} />
              </div>
            )}
            {QUANTITY_UNIT[supplier] && (
              <div className="field">
                <label htmlFor="si-qty">{supplier === "MIESTO_GIJOS" ? "Šiluma, kWh" : "Vanduo, m³"}</label>
                <input id="si-qty" name="quantity" inputMode="decimal" defaultValue={invoice?.quantity?.toString().replace(".", ",") ?? ""} readOnly={ro} />
              </div>
            )}
            <div className="field">
              <label htmlFor="si-note">Pastaba</label>
              <input id="si-note" name="note" defaultValue={invoice?.note ?? ""} readOnly={ro} />
            </div>
            {canEdit && (
              <div className="field">
                <label htmlFor="si-pdf">{invoice?.hasPdf ? "Pakeisti PDF" : "PDF failas"}</label>
                <input id="si-pdf" name="pdf" type="file" accept="application/pdf,.pdf" />
              </div>
            )}
          </div>
          {canEdit && (
            <p className="muted small-note" style={{ marginTop: 10 }}>
              Užtenka dviejų iš trijų sumų – trečia apskaičiuojama.
            </p>
          )}
          {(state.error || deleteError) && <div className="notice error" style={{ marginTop: 12 }}>{state.error ?? deleteError}</div>}
          <div className="tariff-modal-actions">
            {invoice?.hasPdf && (
              <a className="btn" href={`/app/supplier-invoices/${invoice.id}/pdf`} target="_blank" rel="noreferrer">
                Atidaryti PDF
              </a>
            )}
            {canEdit && invoice && (
              <button type="button" className="btn danger" onClick={remove} disabled={deleting}>
                {deleting ? "Trinama…" : "Ištrinti"}
              </button>
            )}
            <span style={{ flex: 1 }} />
            <button type="button" className="btn" onClick={onClose}>
              {canEdit ? "Atšaukti" : "Uždaryti"}
            </button>
            {canEdit && (
              <button type="submit" className="btn primary" disabled={pending}>
                {pending ? "Saugoma…" : "Išsaugoti"}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
