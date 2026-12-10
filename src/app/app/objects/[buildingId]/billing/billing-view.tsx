"use client";

import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  bulkProgressAction,
  issueInvoiceAction,
  sendInvoiceAction,
  startBulkAction,
  stopBulkAction,
} from "@/lib/actions/invoicing-actions";
import type { BulkProgress } from "@/lib/invoicing/bulk";
import type { ExistingInvoice, InvoiceIssue, InvoiceKind, RentTerms } from "@/lib/invoicing/compute";
import { NumberingDialog, RentDialog } from "./rent-dialogs";
import { KindSwitch } from "@/components/kind-switch";
import { MONTHS_LT } from "@/lib/readings";
import { CloseIcon } from "@/components/icons";
import { CompanyTabs, type CompanyTab } from "@/components/company-tabs";
import { MonthPicker } from "@/components/month-picker";

const moneyFmt = new Intl.NumberFormat("lt-LT", { style: "currency", currency: "EUR" });
const money = (milli: number | null) => (milli === null ? "—" : moneyFmt.format(milli / 1000));
const dateTime = (iso: string) =>
  new Intl.DateTimeFormat("lt-LT", { timeZone: "Europe/Vilnius", dateStyle: "short", timeStyle: "short" }).format(new Date(iso));
const periodLabel = (p: string) => `${MONTHS_LT[Number(p.slice(5, 7)) - 1]} ${p.slice(0, 4)}`;

export type BillingRow = {
  unitId: string;
  code: string;
  status: "RENTED" | "SOLD" | "VACANT";
  payerName: string;
  emails: string[];
  bcc: string[];
  series: string | null;
  vatRate: number | null;
  grandTotalMilli: number | null;
  payableMilli: number | null;
  openingBalanceMilli: number | null;
  issues: InvoiceIssue[];
  blocked: string | null;
  existing: ExistingInvoice | null;
  /** Not written yet: the number it would get if written now (nothing reserved). */
  expectedLabel: string | null;
  /** Rent invoices: the unit's terms. */
  rent: RentTerms | null;
};

/** Sent; ready (written, or every figure known); data missing. */
type State = "sent" | "ready" | "missing";
const STATE: Record<State, { label: string; cls: string }> = {
  sent: { label: "Išsiųsta", cls: "paid" },
  ready: { label: "Paruošta", cls: "ready" },
  missing: { label: "Trūksta duomenų", cls: "waiting" },
};
const stateOf = (r: BillingRow): State => (r.existing?.sentAt ? "sent" : r.existing || !r.blocked ? "ready" : "missing");
const failed = (r: BillingRow) => !r.existing?.sentAt && !!r.existing?.sentError;
/** Sent, but SMTP2GO reports it did not reach the recipient (bounced, spam, delayed). */
const undelivered = (r: BillingRow) => !!r.existing?.sentAt && ["hard_bounce", "spam", "soft_bounce"].includes(r.existing.deliveryStatus ?? "");
const DELIVERY: Record<string, { label: string; cls: string }> = {
  delivered: { label: "Pristatyta", cls: "paid" },
  pending: { label: "Išsiųsta", cls: "paid" },
  soft_bounce: { label: "Vėluoja", cls: "waiting" },
  hard_bounce: { label: "Nepristatyta", cls: "debt" },
  spam: { label: "Šlamštas", cls: "debt" },
};
const RECIPIENT: Record<string, string> = {
  delivered: "✓",
  pending: "…",
  soft_bounce: "⏳",
  hard_bounce: "✗",
  spam: "✗",
};
/** Can go out with "Siųsti sąskaitas": not sent yet, can be written (or is), has an address. */
const sendable = (r: BillingRow) =>
  stateOf(r) === "ready" && r.emails.length > 0 && (!r.existing || r.existing.source === "APP" || !!r.existing.pdfKey);

type Filter = "all" | State | "failed" | "noEmail" | "undelivered";

export function BillingView({
  kind,
  rentEnabled,
  buildingId,
  companies,
  companyId,
  companyConfigured,
  senderEmail,
  period,
  latest,
  sentMonths,
  rows,
  emailReady,
  emailHint,
  canManage,
}: {
  kind: InvoiceKind;
  rentEnabled: boolean;
  buildingId: string;
  companies: CompanyTab[];
  companyId: string | null;
  companyConfigured: boolean;
  senderEmail: string | null;
  period: string;
  latest: string;
  sentMonths: string[];
  rows: BillingRow[];
  emailReady: boolean;
  emailHint: string;
  canManage: boolean;
}) {
  const router = useRouter();
  const year = Number(period.slice(0, 4));
  const month = Number(period.slice(5, 7));
  const rentMode = kind === "RENT";
  const target = useMemo(() => ({ buildingId, companyId: companyId ?? "", year, month, kind }), [buildingId, companyId, year, month, kind]);
  const [rentFor, setRentFor] = useState<string | null>(null);
  const [numbering, setNumbering] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [bulk, setBulk] = useState<BulkProgress | null>(null);
  const [, startTransition] = useTransition();

  const go = (next: { company?: string; period?: string; kind?: InvoiceKind }) => {
    const q = new URLSearchParams();
    const c = next.company ?? companyId ?? "";
    if (c && c !== companies[0]?.id) q.set("company", c);
    if ((next.kind ?? kind) === "RENT") q.set("kind", "rent");
    // Switching kind goes to its own default month (rent: current, utilities: previous).
    if (!next.kind || next.kind === kind) q.set("period", next.period ?? period);
    router.push(`?${q}`, { scroll: false });
  };

  // A bulk run lives on the server; follow it (also after a page reload).
  const poll = useCallback(async () => {
    if (!companyId) return null;
    const r = await bulkProgressAction(target);
    setBulk(r.progress ?? null);
    return r.progress ?? null;
  }, [companyId, target]);
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let seen = -1;
    const tick = async () => {
      const p = await poll().catch(() => null);
      if (stop) return;
      // The table follows the run: refreshed when another invoice is done.
      if (p && p.done !== seen && (seen >= 0 || p.finishedAt)) router.refresh();
      if (p) seen = p.done;
      if (p && !p.finishedAt) timer = setTimeout(tick, 1500);
    };
    if (bulk === null || !bulk.finishedAt) void tick();
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
    };
    // Restarted only when a run begins (startedAt changes).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [poll, bulk?.startedAt]);
  const running = !!bulk && !bulk.finishedAt;
  // A finished run's banner, once hidden, stays hidden (also after a reload); a new run shows again.
  const hideKey = `billing.bulkHidden.${buildingId}|${companyId ?? ""}|${year}-${month}|${kind}`;
  const [hiddenRun, setHiddenRun] = useState<string | null>(null);
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read after mount (not on the server)
      setHiddenRun(localStorage.getItem(hideKey));
    } catch {
      setHiddenRun(null);
    }
  }, [hideKey]);
  const hideBulk = () => {
    if (!bulk) return;
    setHiddenRun(bulk.startedAt);
    try {
      localStorage.setItem(hideKey, bulk.startedAt);
    } catch {}
  };
  const showBulk = !!bulk && (running || hiddenRun !== bulk.startedAt);

  const counts = useMemo(
    () => ({
      all: rows.length,
      ready: rows.filter((r) => stateOf(r) === "ready").length,
      sent: rows.filter((r) => stateOf(r) === "sent").length,
      missing: rows.filter((r) => stateOf(r) === "missing").length,
      failed: rows.filter(failed).length,
      noEmail: rows.filter((r) => r.emails.length === 0).length,
    }),
    [rows]
  );
  const toSend = rows.filter(sendable).length;

  const shown = rows.filter((r) => {
    if (filter === "undelivered" ? !undelivered(r) : filter === "failed" ? !failed(r) : filter === "noEmail" ? r.emails.length > 0 : filter !== "all" && stateOf(r) !== filter) return false;
    const q = query.trim().toLowerCase();
    return !q || r.code.toLowerCase().includes(q) || r.payerName.toLowerCase().includes(q) || r.emails.some((e) => e.includes(q));
  });

  function sendAll() {
    if (
      !confirm(
        `Išsiųsti ${toSend} ${rentMode ? "nuomos " : ""}sąskaitų už ${periodLabel(period).toLowerCase()}?\n\nNeišrašytos pirmiau išrašomos. Laiškai siunčiami po vieną (~${Math.max(1, Math.ceil((toSend * 3) / 60))} min.); jau išsiųstos praleidžiamos.`
      )
    )
      return;
    setNotice(null);
    startTransition(async () => {
      const r = await startBulkAction({ ...target, send: true });
      if (r.error) setNotice({ text: r.error, error: true });
      else setBulk(r.progress ?? null);
    });
  }

  const open = rows.find((r) => r.unitId === openId) ?? null;
  const filters: Array<[Filter, string, number]> = [
    ["all", "Visos", counts.all],
    ["ready", "Paruošta", counts.ready],
    ["sent", "Išsiųsta", counts.sent],
    ["missing", "Trūksta duomenų", counts.missing],
    ["noEmail", "Be el. pašto", counts.noEmail],
    ["failed", "Nepavyko", counts.failed],
    ["undelivered", "Nepristatyta", rows.filter(undelivered).length],
  ];

  return (
    <>
      <CompanyTabs companies={companies} activeId={companyId} label="Išrašytos sąskaitos">
      <div className="finance-toolbar billing-toolbar">
        {rentEnabled && <KindSwitch kind={kind} onChange={(k) => go({ kind: k })} />}
        <MonthPicker
          label="Už mėnesį"
          value={period}
          max={latest}
          marked={sentMonths}
          markedLabel="išsiųsta"
          onChange={(p) => go({ period: p })}
        />
        {!companyConfigured && companyId && canManage && (
          <div className="finance-actions">
            <button type="button" className="btn" onClick={() => setNumbering(true)} title="Serijos ir nuo kurio numerio tęsiama">
              Numeracija
            </button>
          </div>
        )}
        {companyConfigured && (
          <div className="finance-actions">
            <button type="button" className="btn" onClick={() => setNumbering(true)} title="Serijos ir nuo kurio numerio tęsiama">
              Numeracija
            </button>
            {!rentMode && (
            <a
              className="btn"
              href={`/app/objects/${buildingId}/billing/csv?company=${encodeURIComponent(companyId ?? "")}&period=${period}`}
              title="Parduotų butų išrašytos sąskaitos — importui į „Centas“"
            >
              Atsisiųsti CSV
            </a>
            )}
            {canManage && (
              <button
                type="button"
                className="btn primary"
                disabled={running || toSend === 0 || !emailReady}
                title={emailReady ? undefined : `El. pašto siuntimas nesukonfigūruotas: ${emailHint}`}
                onClick={sendAll}
              >
                Siųsti sąskaitas ({toSend})
              </button>
            )}
          </div>
        )}
      </div>

      {!companyConfigured && <div className="panel billing-empty">Šiai įmonei sąskaitų serijos dar nenustatytos — nustatykite jas mygtuku „Numeracija“.</div>}
      {companyConfigured && !emailReady && (
        <div className="billing-banner warn">
          El. pašto siuntimas nesukonfigūruotas ({emailHint}). Sąskaitas galima išrašyti, bet ne išsiųsti.
        </div>
      )}

      {bulk && showBulk && (
        <div className={`billing-banner ${running ? "" : bulk.failed.length ? "warn" : "ok"}`}>
          <div className="billing-progress-head">
            <strong>
              {running
                ? `Siunčiama… ${bulk.done} / ${bulk.total}${bulk.current ? ` · ${bulk.current}` : ""}`
                : `${bulk.stopped ? "Sustabdyta" : "Baigta"}: ${bulk.done} / ${bulk.total}`}
            </strong>
            <span className="muted">
              išsiųsta {bulk.sent}, išrašyta {bulk.issued}, praleista {bulk.skipped}
              {bulk.failed.length ? `, nepavyko ${bulk.failed.length}` : ""}
            </span>
            {running && canManage && (
              <button type="button" className="btn small" onClick={() => void stopBulkAction(target)}>
                Sustabdyti
              </button>
            )}
            {!running && (
              <button type="button" className="link-btn" onClick={hideBulk}>
                Slėpti
              </button>
            )}
          </div>
          <div className="billing-bar">
            <span style={{ width: `${bulk.total ? (bulk.done / bulk.total) * 100 : 100}%` }} />
          </div>
          {bulk.failed.length > 0 && (
            <ul className="billing-failed">
              {bulk.failed.map((f, i) => (
                <li key={i}>
                  <strong>{f.code}</strong>: {f.error}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {companyConfigured && (
        <div className="panel">
          <div className="panel-title">
            <h3>
              {rentMode ? "Nuomos sąskaitos" : "Siuntimo eilė"} · {periodLabel(period).toLowerCase()}
            </h3>
            {notice ? (
              <span className={`notice ${notice.error ? "error" : "success"}`} role="status">
                {notice.text}
              </span>
            ) : (
              <span className="muted">{senderEmail ? `Siunčiama iš ${senderEmail}` : "Nenurodytas siuntėjo el. paštas"}</span>
            )}
          </div>
          <div className="filters billing-filters">
            <div className="seg-tabs" role="tablist" aria-label="Būsena">
              {filters
                .filter(([k, , n]) => k === "all" || n > 0 || k === "ready" || k === "sent")
                .map(([k, label, n]) => (
                  <button key={k} type="button" role="tab" aria-selected={filter === k} className={filter === k ? "active" : ""} onClick={() => setFilter(k)}>
                    {label} <span>{n}</span>
                  </button>
                ))}
            </div>
            <div className="field">
              <input
                type="search"
                aria-label="Paieška"
                placeholder="Butas, gavėjas ar el. paštas"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
          </div>
          <div className="scroll">
            <table className="ledger-table billing-table">
              <thead>
                <tr>
                  <th>Butas</th>
                  <th>Gavėjas</th>
                  {rentMode && <th>Nuoma</th>}
                  <th>Nr.</th>
                  <th className="num">Suma</th>
                  <th className="num">Mokėti</th>
                  <th>Laiškas</th>
                  <th aria-label="Veiksmai" />
                </tr>
              </thead>
              <tbody>
                {shown.length === 0 && (
                  <tr>
                    <td colSpan={rentMode ? 8 : 7} className="muted" style={{ padding: 16, textAlign: "center" }}>
                      {rentMode ? "Nėra nuomojamų butų — nuomininkus nurodykite „Patalpos“." : "Nėra sąskaitų."}
                    </td>
                  </tr>
                )}
                {shown.map((r) => {
                  const s = stateOf(r);
                  const ex = r.existing;
                  return (
                    <tr
                      key={r.unitId}
                      className="billing-row"
                      onClick={(e) => {
                        if (!(e.target as HTMLElement).closest("a, button, input, select")) setOpenId(r.unitId);
                      }}
                    >
                      <td>
                        <button type="button" className="unit-link" onClick={() => setOpenId(r.unitId)}>
                          {r.code}
                        </button>
                      </td>
                      <td className="billing-payer">
                        {r.payerName || <span className="muted">—</span>}
                        <div className="muted small-note">
                          {r.emails.length ? r.emails.join(", ") : <span className="billing-err">nėra el. pašto</span>}
                          {r.bcc.length ? ` · BCC ${r.bcc.length}` : ""}
                        </div>
                      </td>
                      {rentMode && (
                        <td className="nowrap">
                          {r.rent?.id ? (
                            <>
                              {money(r.rent.amountMilli)} <span className="muted small-note">+ {r.rent.vatRate} % PVM</span>
                              {!r.rent.active && <div className="muted small-note">išjungta</div>}
                            </>
                          ) : (
                            <span className="muted">nenustatyta</span>
                          )}
                          {canManage && (
                            <div>
                              <button type="button" className="link-btn small-note" onClick={() => setRentFor(r.unitId)}>
                                {r.rent?.id ? "Keisti sąlygas" : "Nustatyti sąlygas"}
                              </button>
                            </div>
                          )}
                        </td>
                      )}
                      <td className="nowrap">{ex?.label ?? (r.expectedLabel ? <span className="muted" title="Numeris, kurį sąskaita gaus ją išrašius">{r.expectedLabel}</span> : <span className="muted">—</span>)}</td>
                      <td className="num">{money(ex?.grandTotalMilli ?? r.grandTotalMilli)}</td>
                      <td className="num">
                        <strong>{money(ex?.payableMilli ?? r.payableMilli)}</strong>
                      </td>
                      <td>
                        <StatusCell row={r} state={s} />
                      </td>
                      <td className="num">
                        <button type="button" className="btn small" onClick={() => setOpenId(r.unitId)}>
                          Peržiūrėti
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {open && companyId && (
        <InvoiceDialog
          key={open.unitId}
          row={open}
          buildingId={buildingId}
          companyId={companyId}
          period={period}
          target={target}
          onRentTerms={rentMode && canManage ? () => setRentFor(open.unitId) : undefined}
          canManage={canManage && !running}
          emailReady={emailReady}
          onClose={() => setOpenId(null)}
          onDone={(text, error) => {
            setNotice({ text, error });
            router.refresh();
          }}
        />
      )}
      {rentFor && companyId && (() => {
        const r = rows.find((x) => x.unitId === rentFor);
        return r?.rent ? (
          <RentDialog
            buildingId={buildingId}
            companyId={companyId}
            unitId={r.unitId}
            code={r.code}
            terms={r.rent}
            onClose={() => setRentFor(null)}
            onSaved={() => {
              setRentFor(null);
              setNotice({ text: `✓ ${r.code}: nuomos sąlygos išsaugotos` });
              router.refresh();
            }}
          />
        ) : null;
      })()}
      {numbering && companyId && (
        <NumberingDialog
          buildingId={buildingId}
          companyId={companyId}
          companyName={companies.find((c) => c.id === companyId)?.name ?? ""}
          kind={kind}
          canManage={canManage}
          onClose={() => setNumbering(false)}
          onSaved={() => {
            setNumbering(false);
            setNotice({ text: "✓ Numeracija išsaugota" });
            router.refresh();
          }}
        />
      )}
    </CompanyTabs>
    </>
  );
}

function StatusCell({ row: r, state: s }: { row: BillingRow; state: State }) {
  const ex = r.existing;
  return (
    <>
      {s === "sent" && ex?.deliveryStatus && DELIVERY[ex.deliveryStatus] ? (
        <span className={`pill fin-pill ${DELIVERY[ex.deliveryStatus].cls}`} title={ex.deliveryDetail ?? undefined}>
          {ex.deliveryStatus === "delivered" ? "✓ " : ""}
          {DELIVERY[ex.deliveryStatus].label}
        </span>
      ) : (
        <span className={`pill fin-pill ${STATE[s].cls}`}>
          {s === "sent" ? "✓ " : ""}
          {STATE[s].label}
        </span>
      )}
      {ex?.sentAt && (
        <div className="muted small-note">
          {ex.deliveryRecipients.length > 0 ? (
            ex.deliveryRecipients.map((d) => (
              <div key={d.email} title={d.detail ?? undefined}>
                {RECIPIENT[d.status] ?? ""} {d.bcc ? "BCC " : ""}
                {d.email}
              </div>
            ))
          ) : (
            ex.sentTo && <div>{ex.sentTo}</div>
          )}
          {dateTime(ex.sentAt)}
        </div>
      )}
      {ex?.sentAt && ex.deliveryDetail && ex.deliveryStatus !== "delivered" && <div className="small-note billing-err">{ex.deliveryDetail}</div>}
      {failed(r) && <div className="small-note billing-err">Nepavyko: {ex!.sentError}</div>}
      {s === "missing" &&
        r.issues
          .filter((i) => i.tone === "err" || r.grandTotalMilli === null)
          .map((i, k) => (
            <div key={k} className="small-note billing-warn">
              {i.text}
            </div>
          ))}
    </>
  );
}

/** One unit's invoice of the month: the PDF (or the preview of what would be written) and its actions. */
function InvoiceDialog({
  row: r,
  buildingId,
  companyId,
  period,
  target,
  onRentTerms,
  canManage,
  emailReady,
  onClose,
  onDone,
}: {
  row: BillingRow;
  buildingId: string;
  companyId: string;
  period: string;
  target: { buildingId: string; companyId: string; year: number; month: number; kind: InvoiceKind };
  onRentTerms?: () => void;
  canManage: boolean;
  emailReady: boolean;
  onClose: () => void;
  onDone: (text: string, error?: boolean) => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const ex = r.existing;
  const s = stateOf(r);
  const own = !ex || ex.source === "APP";

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const pdfUrl = ex?.pdfKey ? `/app/invoices/${ex.id}/pdf` : null;
  // Always a full invoice: the stored one (old system, no PDF) or what would be written now („—“ where data is missing).
  const previewUrl = `/app/objects/${buildingId}/billing/preview?company=${encodeURIComponent(companyId)}&y=${target.year}&m=${target.month}&unit=${r.unitId}${
    target.kind === "RENT" ? "&kind=RENT" : ""
  }${
    ex && !ex.pdfKey ? `&invoice=${ex.id}` : ""
  }`;
  const frame = pdfUrl ? `${pdfUrl}?v=${ex!.version}` : previewUrl;
  const changed = ex && own && !ex.sentAt && r.grandTotalMilli !== null && ex.grandTotalMilli !== r.grandTotalMilli;

  function act(kind: "issue" | "send" | "rewrite") {
    if (kind === "rewrite" && !confirm(`Perrašyti ${r.code} sąskaitą (${ex?.label}) su dabartiniais duomenimis? Numeris liks tas pats.${ex?.sentAt ? "\n\nSąskaita jau išsiųsta — gavėjas turi senąją versiją." : ""}`)) return;
    if (kind === "send" && ex?.sentAt && !confirm(`Sąskaita jau išsiųsta ${dateTime(ex.sentAt)} (${ex.sentTo}). Siųsti dar kartą?`)) return;
    setError(null);
    setLoaded(false);
    startTransition(async () => {
      const res =
        kind === "send"
          ? await sendInvoiceAction({ ...target, unitId: r.unitId })
          : await issueInvoiceAction({ ...target, unitId: r.unitId, rewrite: kind === "rewrite" });
      if (res.error) {
        setError(res.error);
        onDone(`${r.code}: ${res.error}`, true);
        return;
      }
      onDone(
        kind === "send"
          ? `✓ ${r.code} išsiųsta: ${"to" in res ? res.to : ""}`
          : `✓ ${r.code}: ${kind === "rewrite" ? "perrašyta" : "išrašyta"} ${res.label ?? ""}`
      );
    });
  }

  return (
    <div className="modal-backdrop pdf-preview-backdrop" onClick={onClose}>
      <div className="modal pdf-preview billing-dialog" role="dialog" aria-modal="true" aria-label={`${r.code} sąskaita`} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ minWidth: 0 }}>
            <h3>
              {r.code} · {ex?.label ?? (r.expectedLabel ? `${r.expectedLabel} (projektas)` : s === "missing" ? "sąskaita" : "projektas")}
            </h3>
            <div className="muted">
              {r.payerName || "—"} · {periodLabel(period).toLowerCase()}
            </div>
          </div>
          <div className="pdf-preview-actions">
            {onRentTerms && (
              <button type="button" className="btn" onClick={onRentTerms}>
                Nuomos sąlygos
              </button>
            )}
            {pdfUrl && (
              <a href={`${pdfUrl}?download=1`} className="btn pdf-download">
                Atsisiųsti
              </a>
            )}
            {canManage && own && (
              <>
                {!ex && (
                  <button type="button" className="btn" disabled={pending || !!r.blocked} title={r.blocked ?? undefined} onClick={() => act("issue")}>
                    Išrašyti
                  </button>
                )}
                {ex && (
                  <button type="button" className="btn" disabled={pending || !!r.blocked} title={r.blocked ?? undefined} onClick={() => act("rewrite")}>
                    Perrašyti
                  </button>
                )}
              </>
            )}
            {canManage && (
              <button
                type="button"
                className={`btn ${ex?.sentAt ? "" : "primary"}`}
                disabled={pending || !emailReady || r.emails.length === 0 || (!ex && !!r.blocked) || (!!ex && !own && !ex.pdfKey)}
                title={!emailReady ? "Nesukonfigūruotas el. pašto siuntimas" : r.emails.length === 0 ? "Nėra el. pašto" : undefined}
                onClick={() => act("send")}
              >
                {pending ? "…" : ex?.sentAt ? "Siųsti dar kartą" : "Siųsti"}
              </button>
            )}
            <button type="button" className="link-btn" onClick={onClose} aria-label="Uždaryti">
              <CloseIcon />
            </button>
          </div>
        </div>

        <div className="billing-dialog-status">
          <StatusCell row={r} state={s} />
          {r.emails.length > 0 && !ex?.sentAt && <span className="muted small-note">Gavėjas: {r.emails.join(", ")}{r.bcc.length ? ` (+ BCC ${r.bcc.join(", ")})` : ""}</span>}
          {changed && <span className="small-note billing-warn">Duomenys pasikeitė: perrašius būtų {money(r.grandTotalMilli)}</span>}
          {s === "ready" && r.issues.length > 0 && !ex && r.issues.map((i, k) => <span key={k} className="small-note billing-warn">{i.text}</span>)}
          {error && <span className="small-note billing-err">{error}</span>}
        </div>

        <div className="pdf-preview-frame">
          {(!loaded || pending) && <div className="muted pdf-preview-loading">{pending ? "Vykdoma…" : "Kraunama sąskaita…"}</div>}
          {!pending && <iframe key={frame} src={frame} title={`${r.code} sąskaita`} onLoad={() => setLoaded(true)} />}
        </div>
      </div>
    </div>
  );
}
