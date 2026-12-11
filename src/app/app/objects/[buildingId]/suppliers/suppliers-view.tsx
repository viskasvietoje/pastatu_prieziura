"use client";

import { useRouter } from "next/navigation";
import { EsoScanDialog } from "@/components/eso-scan";
import { HeatScanDialog } from "@/components/heat-scan";
import { SupplierLinesDialog } from "@/components/supplier-lines";
import { CompanyTabs, type CompanyTab } from "@/components/company-tabs";
import type { HeatScan } from "@/lib/heat-scan";
import { useActionState, useEffect, useMemo, useState } from "react";
import type { Supplier } from "@prisma/client";
import { CloseIcon } from "@/components/icons";
import { QUANTITY_UNIT, SUPPLIERS } from "@/lib/suppliers";
import {
  deleteSupplierInvoiceAction,
  saveSupplierInvoiceAction,
  uploadSupplierPdfAction,
  type SupplierActionResult,
} from "@/lib/actions/supplier-invoice-actions";
import { PeriodPicker, keyOf, longMonth, monthOf, presets, yearOf, type MonthKey, type Range } from "./period-picker";
import { SupplierChart, SUPPLIER_COLOR } from "./supplier-chart";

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
  /** Enefit: how many objects' lines were read. */
  lineCount: number;
};

const eurFmt = new Intl.NumberFormat("lt-LT", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const eur = (milli: number) => eurFmt.format(milli / 1000);
const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;
const PERIOD_STORE = "suppliers.period";

/** Everything about an invoice, for the cell's tooltip. */
function details(i: SupplierInvoiceRow) {
  return [
    i.number && `Nr. ${i.number}`,
    `be PVM ${eur(i.netMilli)} €, PVM ${eur(i.vatMilli)} €, su PVM ${eur(i.totalMilli)} €`,
    i.powerFeeNetMilli !== null && `galios dedamoji ${eur(i.powerFeeNetMilli)} € be PVM`,
    i.supplier === "ESO" && i.kwh !== null && `${i.kwh.toLocaleString("lt-LT")} kWh`,
    i.quantity !== null && `${i.quantity.toLocaleString("lt-LT", { maximumFractionDigits: 3 })} ${QUANTITY_UNIT[i.supplier]}`,
    i.note,
  ]
    .filter(Boolean)
    .join("\n");
}

export function SuppliersView({
  buildingId,
  invoices,
  lastMonth,
  canEdit,
  esoScans,
  companies,
  activeCompanyId,
  buyer,
}: {
  buildingId: string;
  invoices: SupplierInvoiceRow[];
  lastMonth: { year: number; month: number };
  canEdit: boolean;
  /** "YYYY-M" → the month's kept ESO statement (only for those who may upload). */
  esoScans: Record<string, string>;
  /** The building's companies receiving suppliers' invoices (tabs when two or more). */
  companies: CompanyTab[];
  activeCompanyId: string | null;
  /** The shown tab's buyer: "" for the main one. */
  buyer: string;
}) {
  const router = useRouter();
  const [scanIds, setScanIds] = useState<string[]>([]);
  const [heatScans, setHeatScans] = useState<HeatScan[]>([]);
  const [linesIds, setLinesIds] = useState<string[]>([]);
  const current = keyOf(lastMonth.year, lastMonth.month) + 1;
  const first = invoices.length ? Math.min(...invoices.map((i) => keyOf(i.year, i.month))) : current - 12;
  const options = useMemo(() => presets(current, first), [current, first]);
  const [presetId, setPresetId] = useState<string | null>("last-12");
  const [range, setRange] = useState<Range>(options.find((o) => o.id === "last-12")!.range);
  const [withVat, setWithVat] = useState(false);
  const [editing, setEditing] = useState<{ invoice: SupplierInvoiceRow | null; supplier: Supplier; period: string } | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [messages, setMessages] = useState<SupplierActionResult[]>([]);

  // The chosen period and VAT switch survive a reload (this browser only).
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PERIOD_STORE) ?? "null") as { presetId: string | null; range: Range; withVat: boolean } | null;
      if (!saved) return;
      const preset = saved.presetId ? options.find((o) => o.id === saved.presetId) : null;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restoring the viewer's choice after hydration
      setPresetId(preset ? preset.id : null);
      setRange(preset ? preset.range : saved.range);
      setWithVat(Boolean(saved.withVat));
    } catch {}
  }, [options]);
  function remember(next: { presetId: string | null; range: Range; withVat: boolean }) {
    try {
      localStorage.setItem(PERIOD_STORE, JSON.stringify(next));
    } catch {}
  }

  // A month may have several invoices of a supplier (UAB E47 gets two from ESO): summed in the cell.
  const byMonth = useMemo(() => {
    const m = new Map<string, SupplierInvoiceRow[]>();
    for (const i of invoices) {
      const k = `${i.supplier}|${keyOf(i.year, i.month)}`;
      m.set(k, [...(m.get(k) ?? []), i]);
    }
    return m;
  }, [invoices]);
  const amount = (i: SupplierInvoiceRow) => (withVat ? i.totalMilli : i.netMilli);

  // Months of the period, newest first; not past the current month unless invoices are there.
  const lastShown = Math.min(range.to, Math.max(current, ...invoices.map((i) => keyOf(i.year, i.month))));
  const months: MonthKey[] = [];
  for (let k = lastShown; k >= range.from; k--) months.push(k);
  const inRange = invoices.filter((i) => {
    const k = keyOf(i.year, i.month);
    return k >= range.from && k <= range.to;
  });
  const sumOf = (xs: SupplierInvoiceRow[]) => xs.reduce((a, i) => a + amount(i), 0);

  async function onFiles(files: FileList | null) {
    if (!files?.length) return;
    const results: SupplierActionResult[] = [];
    for (const file of Array.from(files)) {
      setUploading(file.name);
      const fd = new FormData();
      fd.append("pdf", file);
      try {
        const res = await uploadSupplierPdfAction(buildingId, fd, activeCompanyId ?? "");
        results.push(res);
        // An ESO statement: show what its meters read.
        if (res.esoScanId) setScanIds((ids) => [...ids, res.esoScanId!]);
        // Miesto gijos: the premises' heat to check and approve.
        if (res.heatScan) setHeatScans((xs) => [...xs, res.heatScan!]);
        // Enefit: its objects and the units they are.
        if (res.linesInvoiceId) setLinesIds((ids) => [...ids, res.linesInvoiceId!]);
      } catch {
        results.push({ error: `${file.name}: nepavyko įkelti.` });
      }
    }
    setUploading(null);
    setMessages(results);
    router.refresh();
  }

  const upload = canEdit && (
            <label className={`btn primary${uploading ? " disabled" : ""}`} title="ESO, Enefit, Miesto gijų ar Vilniaus vandenų sąskaitų PDF (galima kelis)">
              {uploading ? `Skaitoma: ${uploading}…` : "Įkelti"}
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
          );

  return (
    <>
      <CompanyTabs companies={companies} activeId={activeCompanyId} label="Pirkėjas" actions={companies.length >= 2 ? upload : undefined}>
      <div className="panel supplier-head">
        <div className="supplier-head-row">
          <h3>Tiekėjų sąskaitos</h3>
          {companies.length < 2 && upload}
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
      </div>

      <SupplierChart
        invoices={invoices.map((i) => ({ supplier: i.supplier, key: keyOf(i.year, i.month), netMilli: i.netMilli, totalMilli: i.totalMilli }))}
        range={range}
        withVat={withVat}
        filters={
          <>
            <PeriodPicker
              value={range}
              presetId={presetId}
              options={options}
              onChange={(r, id) => {
                setRange(r);
                setPresetId(id);
                remember({ presetId: id, range: r, withVat });
              }}
            />
            <label className="vat-toggle">
              <input
                type="checkbox"
                role="switch"
                checked={withVat}
                onChange={(e) => {
                  setWithVat(e.target.checked);
                  remember({ presetId, range, withVat: e.target.checked });
                }}
              />
              <span className="switch" aria-hidden />
              Su PVM
            </label>
          </>
        }
      />

      <div className="panel">
        <div className="scroll">
          <table className="tariffs-table supplier-table">
            <thead>
              <tr>
                <th>Mėnuo</th>
                {SUPPLIERS.map((s) => (
                  <th key={s.id} className="num">
                    <span className="th-key" style={{ background: SUPPLIER_COLOR[s.id] }} />
                    {s.name}
                    <div className="th-unit">{s.what}</div>
                  </th>
                ))}
                <th className="num">
                  Iš viso
                  <div className="th-unit">{withVat ? "su PVM" : "be PVM"}, €</div>
                </th>
              </tr>
            </thead>
            <tbody>
              {months.map((k) => {
                const row = SUPPLIERS.map((s) => byMonth.get(`${s.id}|${k}`) ?? []);
                const total = row.reduce((a, xs) => a + sumOf(xs), 0);
                return (
                  <tr key={k}>
                    <td>
                      <strong>{longMonth(k)}</strong>
                    </td>
                    {SUPPLIERS.map((s, j) => {
                      const parts = row[j];
                      const edit = (inv: SupplierInvoiceRow | null) => setEditing({ invoice: inv, supplier: s.id, period: ym(yearOf(k), monthOf(k)) });
                      const open = parts.length || canEdit ? () => edit(parts[0] ?? null) : undefined;
                      return (
                        <td key={s.id} className={`num${open ? " clickable-cell" : ""}`} onClick={open} title={parts.length ? parts.map(details).join("\n\n") : undefined}>
                          {parts.length === 0 ? (
                            <span className="muted">—</span>
                          ) : parts.length === 1 ? (
                            eur(amount(parts[0]))
                          ) : (
                            <>
                              <strong>{eur(sumOf(parts))}</strong>
                              <div className="supplier-parts">
                                {parts.map((p) => (
                                  <button
                                    key={p.id}
                                    type="button"
                                    className="link-btn"
                                    title={details(p)}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      edit(p);
                                    }}
                                  >
                                    {eur(amount(p))}
                                  </button>
                                ))}
                              </div>
                            </>
                          )}
                        </td>
                      );
                    })}
                    <td className="num">{row.some((xs) => xs.length) ? <strong>{eur(total)}</strong> : <span className="muted">—</span>}</td>
                  </tr>
                );
              })}
            </tbody>
            {inRange.length > 0 && (
              <tfoot>
                <tr>
                  <td>
                    <strong>Iš viso</strong>
                  </td>
                  {SUPPLIERS.map((s) => {
                    const xs = inRange.filter((i) => i.supplier === s.id);
                    return (
                      <td key={s.id} className="num">
                        {xs.length ? <strong>{eur(sumOf(xs))}</strong> : <span className="muted">—</span>}
                      </td>
                    );
                  })}
                  <td className="num">
                    <strong>{eur(sumOf(inRange))}</strong>
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      </CompanyTabs>

      {editing && (
        <InvoiceDialog
          key={`${editing.invoice?.id ?? "new"}|${editing.supplier}|${editing.period}`}
          buildingId={buildingId}
          invoice={editing.invoice}
          supplier={editing.supplier}
          period={editing.period}
          canEdit={canEdit}
          scanId={editing.invoice?.supplier === "ESO" ? esoScans[`${editing.invoice.year}-${editing.invoice.month}`] : undefined}
          onOpenScan={(id) => setScanIds((ids) => [...ids, id])}
          onOpenLines={(id) => setLinesIds((ids) => [...ids, id])}
          onNew={() => setEditing({ invoice: null, supplier: editing.supplier, period: editing.period })}
          siblings={editing.invoice ? (byMonth.get(`${editing.invoice.supplier}|${keyOf(editing.invoice.year, editing.invoice.month)}`) ?? []) : []}
          onSwitch={(inv) => setEditing({ invoice: inv, supplier: inv.supplier, period: editing.period })}
          buyer={buyer}
          onClose={() => setEditing(null)}
          onDone={(r) => {
            setMessages([r]);
            setEditing(null);
          }}
        />
      )}
      {scanIds.length === 0 && heatScans.length > 0 && (
        <HeatScanDialog key={`${heatScans.length}-${heatScans[0].year}-${heatScans[0].month}`} scan={heatScans[0]} onClose={() => setHeatScans((xs) => xs.slice(1))} />
      )}
      {scanIds.length > 0 && <EsoScanDialog key={scanIds[0]} id={scanIds[0]} onClose={() => setScanIds((ids) => ids.slice(1))} />}
      {scanIds.length === 0 && heatScans.length === 0 && linesIds.length > 0 && (
        <SupplierLinesDialog key={linesIds[0]} id={linesIds[0]} onClose={() => setLinesIds((ids) => ids.slice(1))} />
      )}
    </>
  );
}

const money = (milli: number | null | undefined) => (milli == null ? "" : (milli / 1000).toFixed(2).replace(".", ","));

function InvoiceDialog({
  buildingId,
  invoice,
  supplier: initialSupplier,
  period,
  canEdit,
  scanId,
  onOpenScan,
  onOpenLines,
  onNew,
  siblings,
  onSwitch,
  buyer,
  onClose,
  onDone,
}: {
  buildingId: string;
  invoice: SupplierInvoiceRow | null;
  supplier: Supplier;
  period: string;
  canEdit: boolean;
  scanId?: string;
  onOpenScan: (id: string) => void;
  onOpenLines: (id: string) => void;
  /** Another invoice of the same supplier and month. */
  onNew: () => void;
  /** All this supplier's invoices of the month (several are summed). */
  siblings: SupplierInvoiceRow[];
  onSwitch: (inv: SupplierInvoiceRow) => void;
  buyer: string;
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
          {invoice && canEdit && (
            <button type="button" className="link-btn small-note" style={{ marginLeft: "auto", marginRight: 12 }} onClick={onNew} title="Kai tiekėjas už mėnesį atsiuntė kelias sąskaitas – jos sumuojamos">
              + Kita šio mėnesio sąskaita
            </button>
          )}
          <button type="button" className="link-btn" onClick={onClose} aria-label="Uždaryti">
            <CloseIcon />
          </button>
        </div>
        {siblings.length > 1 && (
          <div className="supplier-siblings">
            <span className="muted">Šio mėnesio sąskaitos ({siblings.length}), sumuojamos:</span>
            {siblings.map((x) => (
              <span key={x.id} className={`supplier-sibling${x.id === invoice?.id ? " on" : ""}`}>
                <button type="button" className="link-btn" onClick={() => x.id !== invoice?.id && onSwitch(x)}>
                  {x.number ?? "be numerio"} · {money(x.totalMilli)} €
                </button>
                {x.hasPdf && (
                  <a href={`/app/supplier-invoices/${x.id}/pdf`} target="_blank" rel="noreferrer" title={`${x.number ?? ""} PDF`}>
                    PDF
                  </a>
                )}
              </span>
            ))}
          </div>
        )}
        <form action={action}>
          <input type="hidden" name="buyer" value={buyer} />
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
                Atidaryti PDF{siblings.length > 1 && invoice.number ? ` (${invoice.number})` : ""}
              </a>
            )}
            {scanId && (
              <button type="button" className="btn" onClick={() => onOpenScan(scanId)} title="Kurių butų skaitliukai nuskaityti iš ESO išklotinės">
                Atidaryti nuskaitymą
              </button>
            )}
            {invoice && invoice.lineCount > 0 && canEdit && (
              <button type="button" className="btn" onClick={() => onOpenLines(invoice.id)} title="Sąskaitos objektai ir kuriems butams jie priskirti">
                Eilutės ({invoice.lineCount})
              </button>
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
