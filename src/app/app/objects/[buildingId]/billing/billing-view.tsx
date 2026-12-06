"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useTransition,
} from "react";
import { useRouter } from "next/navigation";
import {
  bulkProgressAction,
  issueInvoiceAction,
  sendInvoiceAction,
  startBulkAction,
  stopBulkAction,
} from "@/lib/actions/invoicing-actions";
import type { BulkProgress } from "@/lib/invoicing/bulk";
import type { ExistingInvoice, InvoiceIssue } from "@/lib/invoicing/compute";
import { MONTHS_LT } from "@/lib/readings";

const moneyFmt = new Intl.NumberFormat("lt-LT", {
  style: "currency",
  currency: "EUR",
});
const money = (milli: number | null) =>
  milli === null ? "—" : moneyFmt.format(milli / 1000);
const dateTime = (iso: string) =>
  new Intl.DateTimeFormat("lt-LT", {
    timeZone: "Europe/Vilnius",
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date(iso));
const periodLabel = (p: string) =>
  `${MONTHS_LT[Number(p.slice(5, 7)) - 1]} ${p.slice(0, 4)}`;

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
};

type State = "ready" | "attention" | "issued" | "sent" | "error" | "legacy";
const STATE: Record<State, { label: string; cls: string }> = {
  ready: { label: "Paruošta", cls: "muted" },
  attention: { label: "Reikia dėmesio", cls: "waiting" },
  issued: { label: "Išrašyta", cls: "overpaid" },
  sent: { label: "Išsiųsta", cls: "paid" },
  error: { label: "Siuntimo klaida", cls: "debt" },
  legacy: { label: "Senoje sistemoje", cls: "muted" },
};

function stateOf(r: BillingRow): State {
  const ex = r.existing;
  if (ex && ex.source !== "APP") return "legacy";
  if (ex?.sentAt) return "sent";
  if (ex?.sentError) return "error";
  if (ex) return "issued";
  return r.blocked ? "attention" : "ready";
}

export function BillingView({
  buildingId,
  companies,
  companyId,
  companyConfigured,
  senderEmail,
  period,
  periods,
  rows,
  emailReady,
  canManage,
}: {
  buildingId: string;
  companies: Array<{ id: string; name: string }>;
  companyId: string | null;
  companyConfigured: boolean;
  senderEmail: string | null;
  period: string;
  periods: string[];
  rows: BillingRow[];
  emailReady: boolean;
  canManage: boolean;
}) {
  const router = useRouter();
  const year = Number(period.slice(0, 4));
  const month = Number(period.slice(5, 7));
  const target = useMemo(
    () => ({ buildingId, companyId: companyId ?? "", year, month }),
    [buildingId, companyId, year, month],
  );
  const [filter, setFilter] = useState<"all" | State>("all");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    text: string;
    error?: boolean;
  } | null>(null);
  const [bulk, setBulk] = useState<BulkProgress | null>(null);
  const [, startTransition] = useTransition();

  const go = (next: { company?: string; period?: string }) => {
    const q = new URLSearchParams();
    const c = next.company ?? companyId ?? "";
    if (c && c !== companies[0]?.id) q.set("company", c);
    q.set("period", next.period ?? period);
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
    const tick = async () => {
      const p = await poll().catch(() => null);
      if (stop) return;
      if (p && !p.finishedAt) timer = setTimeout(tick, 1500);
      else if (p?.finishedAt) router.refresh();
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

  const counts = useMemo(() => {
    const c: Record<State, number> = {
      ready: 0,
      attention: 0,
      issued: 0,
      sent: 0,
      error: 0,
      legacy: 0,
    };
    for (const r of rows) c[stateOf(r)]++;
    return c;
  }, [rows]);
  const totalMilli = rows.reduce(
    (s, r) => s + (r.existing?.grandTotalMilli ?? r.grandTotalMilli ?? 0),
    0,
  );
  const toSend = rows.filter((r) => {
    const s = stateOf(r);
    return (
      (s === "ready" || s === "issued" || s === "error") && r.emails.length > 0
    );
  }).length;
  const toIssue = counts.ready;

  const shown = rows.filter((r) => {
    if (filter !== "all" && stateOf(r) !== filter) return false;
    const q = query.trim().toLowerCase();
    return (
      !q ||
      r.code.toLowerCase().includes(q) ||
      r.payerName.toLowerCase().includes(q) ||
      r.emails.some((e) => e.includes(q))
    );
  });

  function act(r: BillingRow, kind: "issue" | "send" | "rewrite") {
    if (
      kind === "rewrite" &&
      !confirm(
        `Perrašyti ${r.code} sąskaitą (${r.existing?.label}) su dabartiniais duomenimis? Numeris liks tas pats.${r.existing?.sentAt ? "\n\nSąskaita jau išsiųsta — gavėjas turi senąją versiją." : ""}`,
      )
    )
      return;
    if (
      kind === "send" &&
      r.existing?.sentAt &&
      !confirm(
        `${r.code} sąskaita jau išsiųsta ${dateTime(r.existing.sentAt)} (${r.existing.sentTo}). Siųsti dar kartą?`,
      )
    )
      return;
    setBusy(r.unitId);
    setNotice(null);
    startTransition(async () => {
      const res =
        kind === "send"
          ? await sendInvoiceAction({ ...target, unitId: r.unitId })
          : await issueInvoiceAction({
              ...target,
              unitId: r.unitId,
              rewrite: kind === "rewrite",
            });
      setBusy(null);
      if (res.error)
        setNotice({ text: `${r.code}: ${res.error}`, error: true });
      else if (kind === "send")
        setNotice({
          text: `✓ ${r.code}${res.label ? ` (${res.label})` : ""} išsiųsta: ${"to" in res ? res.to : ""}`,
        });
      else
        setNotice({
          text: `✓ ${r.code}: ${kind === "rewrite" ? "perrašyta" : "išrašyta"} ${res.label}`,
        });
      router.refresh();
    });
  }

  function startAll(send: boolean) {
    const n = send ? toSend : toIssue;
    const text = send
      ? `Išrašyti trūkstamas ir išsiųsti ${n} sąskaitų už ${periodLabel(period)}?\n\nLaiškai siunčiami po vieną (~${Math.ceil((n * 3) / 60)} min.). Jau išsiųstos ir senoje sistemoje išrašytos praleidžiamos.`
      : `Išrašyti ${n} sąskaitų už ${periodLabel(period)} (be siuntimo)?`;
    if (!confirm(text)) return;
    setNotice(null);
    startTransition(async () => {
      const r = await startBulkAction({ ...target, send });
      if (r.error) setNotice({ text: r.error, error: true });
      else setBulk(r.progress ?? null);
    });
  }

  const preview = (r: BillingRow) =>
    `/app/objects/${buildingId}/billing/preview?company=${encodeURIComponent(companyId ?? "")}&y=${year}&m=${month}&unit=${r.unitId}`;

  return (
    <>
      <div className="finance-toolbar billing-toolbar">
        <div className="billing-pickers">
          {companies.length > 1 && (
            <div className="company-switch">
              <label htmlFor="bill-company">Sąskaitas išrašo</label>
              <select
                id="bill-company"
                value={companyId ?? ""}
                onChange={(e) => go({ company: e.target.value })}
              >
                {companies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="company-switch">
            <label htmlFor="bill-period">Už mėnesį</label>
            <select
              id="bill-period"
              value={period}
              onChange={(e) => go({ period: e.target.value })}
            >
              {periods.map((p) => (
                <option key={p} value={p}>
                  {periodLabel(p)}
                </option>
              ))}
            </select>
          </div>
        </div>
        {canManage && companyConfigured && (
          <div className="finance-actions">
            <button
              type="button"
              className="btn"
              disabled={running || toIssue === 0}
              onClick={() => startAll(false)}
            >
              Išrašyti visas ({toIssue})
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={running || toSend === 0 || !emailReady}
              title={
                emailReady
                  ? undefined
                  : "Serveryje nesukonfigūruotas el. pašto siuntimas (SMTP2GO_API_KEY)"
              }
              onClick={() => startAll(true)}
            >
              Išrašyti ir siųsti visas ({toSend})
            </button>
          </div>
        )}
      </div>

      {!companyConfigured && (
        <div className="panel billing-empty">
          Šiai įmonei sąskaitų serijos dar nenustatytos — sąskaitos čia
          neišrašomos.
        </div>
      )}
      {companyConfigured && !emailReady && (
        <div className="billing-banner warn">
          El. pašto siuntimas serveryje nesukonfigūruotas (trūksta{" "}
          <code>SMTP2GO_API_KEY</code>). Sąskaitas galima išrašyti, bet ne
          išsiųsti.
        </div>
      )}

      {bulk && (
        <div
          className={`billing-banner ${running ? "" : bulk.failed.length ? "warn" : "ok"}`}
        >
          <div className="billing-progress-head">
            <strong>
              {running
                ? `${bulk.send ? "Siunčiama" : "Išrašoma"}… ${bulk.done} / ${bulk.total}${bulk.current ? ` · ${bulk.current}` : ""}`
                : `${bulk.stopped ? "Sustabdyta" : "Baigta"}: ${bulk.done} / ${bulk.total}`}
            </strong>
            <span className="muted">
              išrašyta {bulk.issued}
              {bulk.send ? `, išsiųsta ${bulk.sent}` : ""}, praleista{" "}
              {bulk.skipped}
              {bulk.failed.length ? `, klaidų ${bulk.failed.length}` : ""}
            </span>
            {running && canManage && (
              <button
                type="button"
                className="btn small"
                onClick={() => void stopBulkAction(target)}
              >
                Sustabdyti
              </button>
            )}
            {!running && (
              <button
                type="button"
                className="link-btn"
                onClick={() => setBulk(null)}
              >
                Slėpti
              </button>
            )}
          </div>
          <div className="billing-bar">
            <span
              style={{
                width: `${bulk.total ? (bulk.done / bulk.total) * 100 : 100}%`,
              }}
            />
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
        <>
          <div className="metrics">
            <div className="metric">
              <div className="label">Sąskaitų</div>
              <strong>{rows.length}</strong>
              <div className="muted">iš viso {money(totalMilli)}</div>
            </div>
            <div className="metric">
              <div className="label">Išsiųsta</div>
              <strong style={{ color: "#248256" }}>{counts.sent}</strong>
              <div className="muted">
                išrašyta, laukia siuntimo: {counts.issued + counts.error}
                {counts.legacy ? ` · senoje sistemoje: ${counts.legacy}` : ""}
              </div>
            </div>
            <div className="metric">
              <div className="label">Neišrašyta</div>
              <strong>{counts.ready + counts.attention}</strong>
              <div
                className="muted"
                style={{ color: counts.attention ? "#9a6700" : undefined }}
              >
                {counts.attention
                  ? `reikia dėmesio: ${counts.attention}`
                  : "visos paruoštos"}
              </div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-title">
              <h3>Sąskaitos už {periodLabel(period).toLowerCase()}</h3>
              {notice ? (
                <span
                  className={`notice ${notice.error ? "error" : "success"}`}
                  role="status"
                >
                  {notice.text}
                </span>
              ) : (
                <span className="muted">
                  {senderEmail
                    ? `Siunčiama iš ${senderEmail}`
                    : "Nenurodytas siuntėjo el. paštas"}
                </span>
              )}
            </div>
            <div className="filters">
              <div className="field">
                <label htmlFor="bill-search">Paieška</label>
                <input
                  id="bill-search"
                  type="search"
                  placeholder="Butas, mokėtojas ar el. paštas"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="bill-state">Būsena</label>
                <select
                  id="bill-state"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value as "all" | State)}
                >
                  <option value="all">Visos ({rows.length})</option>
                  {(Object.keys(STATE) as State[])
                    .filter((s) => counts[s] > 0)
                    .map((s) => (
                      <option key={s} value={s}>
                        {STATE[s].label} ({counts[s]})
                      </option>
                    ))}
                </select>
              </div>
            </div>
            <div className="scroll">
              <table className="ledger-table billing-table">
                <thead>
                  <tr>
                    <th>Butas</th>
                    <th>Mokėtojas</th>
                    <th>Nr.</th>
                    <th className="num">Suma</th>
                    <th className="num">Mokėti</th>
                    <th>Būsena</th>
                    <th aria-label="Veiksmai" />
                  </tr>
                </thead>
                <tbody>
                  {shown.length === 0 && (
                    <tr>
                      <td
                        colSpan={7}
                        className="muted"
                        style={{ padding: 16, textAlign: "center" }}
                      >
                        Nėra sąskaitų.
                      </td>
                    </tr>
                  )}
                  {shown.map((r) => {
                    const s = stateOf(r);
                    const ex = r.existing;
                    const own = !ex || ex.source === "APP";
                    const changed =
                      ex &&
                      own &&
                      r.grandTotalMilli !== null &&
                      ex.grandTotalMilli !== r.grandTotalMilli;
                    const isBusy = busy === r.unitId;
                    return (
                      <tr key={r.unitId}>
                        <td>
                          <strong>{r.code}</strong>
                        </td>
                        <td className="billing-payer">
                          {r.payerName || <span className="muted">—</span>}
                          <div className="muted small-note">
                            {r.emails.length ? (
                              r.emails.join(", ")
                            ) : (
                              <span style={{ color: "#c0392b" }}>
                                nėra el. pašto
                              </span>
                            )}
                            {r.bcc.length ? ` · BCC ${r.bcc.length}` : ""}
                          </div>
                        </td>
                        <td className="nowrap">
                          {ex ? (
                            (ex.label ?? <span className="muted">—</span>)
                          ) : (
                            <span className="muted">
                              {r.series ? `${r.series} —` : "—"}
                            </span>
                          )}
                        </td>
                        <td className="num">
                          {money(ex?.grandTotalMilli ?? r.grandTotalMilli)}
                        </td>
                        <td className="num">
                          <strong>
                            {money(ex?.payableMilli ?? r.payableMilli)}
                          </strong>
                        </td>
                        <td>
                          <span className={`pill fin-pill ${STATE[s].cls}`}>
                            {STATE[s].label}
                          </span>
                          {ex?.sentAt && (
                            <div
                              className="muted small-note"
                              title={ex.sentTo ?? undefined}
                            >
                              {dateTime(ex.sentAt)}
                            </div>
                          )}
                          {ex?.sentError && !ex.sentAt && (
                            <div className="small-note billing-err">
                              {ex.sentError}
                            </div>
                          )}
                          {changed && (
                            <div className="small-note billing-warn">
                              Duomenys pasikeitė: dabar būtų{" "}
                              {money(r.grandTotalMilli)}
                            </div>
                          )}
                          {!ex &&
                            r.issues.map((i, k) => (
                              <div
                                key={k}
                                className={`small-note ${i.tone === "err" ? "billing-err" : "billing-warn"}`}
                              >
                                {i.text}
                              </div>
                            ))}
                        </td>
                        <td>
                          <div className="billing-actions">
                            {own && r.grandTotalMilli !== null && (
                              <a
                                className="btn small"
                                href={preview(r)}
                                target="_blank"
                                rel="noreferrer"
                              >
                                Peržiūra
                              </a>
                            )}
                            {ex?.pdfKey && (
                              <a
                                className="btn small"
                                href={`/app/invoices/${ex.id}/pdf`}
                                target="_blank"
                                rel="noreferrer"
                              >
                                PDF
                              </a>
                            )}
                            {canManage && own && !running && (
                              <>
                                {!ex && (
                                  <button
                                    type="button"
                                    className="btn small"
                                    disabled={isBusy || !!r.blocked}
                                    title={r.blocked ?? undefined}
                                    onClick={() => act(r, "issue")}
                                  >
                                    Išrašyti
                                  </button>
                                )}
                                {ex && (
                                  <button
                                    type="button"
                                    className="btn small"
                                    disabled={isBusy}
                                    onClick={() => act(r, "rewrite")}
                                  >
                                    Perrašyti
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className={`btn small ${ex?.sentAt ? "" : "primary"}`}
                                  disabled={
                                    isBusy ||
                                    !emailReady ||
                                    r.emails.length === 0 ||
                                    (!ex && !!r.blocked)
                                  }
                                  title={
                                    !emailReady
                                      ? "Nesukonfigūruotas el. pašto siuntimas"
                                      : r.emails.length === 0
                                        ? "Nėra el. pašto"
                                        : undefined
                                  }
                                  onClick={() => act(r, "send")}
                                >
                                  {isBusy
                                    ? "…"
                                    : ex?.sentAt
                                      ? "Siųsti dar kartą"
                                      : "Siųsti"}
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </>
  );
}
