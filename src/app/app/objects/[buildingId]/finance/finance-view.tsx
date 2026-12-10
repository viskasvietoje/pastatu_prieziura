"use client";

import { CompanyTabs } from "@/components/company-tabs";
import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { deleteLedgerEntryAction, setPaymentKindAction, updateLedgerEntryAction } from "@/lib/actions/finance-actions";
import { KindSwitch, type InvoiceKindValue } from "@/components/kind-switch";
import { useSearchParams } from "next/navigation";
import { CloseIcon, EditIcon, PlusIcon, SortDownIcon, SortIcon, SortUpIcon, TrashIcon } from "@/components/icons";
import { PaymentDialog } from "./payment-dialog";
import { UnassignedPayments, type OpenPayment } from "./unassigned-payments";
import { MONTHS_LT } from "@/lib/readings";
import type { FinanceState, LedgerEntry, MonthTotals, OccupantAccount, UnitFinance } from "@/lib/finance";

const moneyFmt = new Intl.NumberFormat("lt-LT", { style: "currency", currency: "EUR" });
const money = (milli: number) => moneyFmt.format(milli / 1000);

const STATE_LABEL: Record<FinanceState, string> = {
  debt: "Skola",
  waiting: "Laukiama apmokėjimo",
  paid: "Apmokėta",
  overpaid: "Permoka",
};
const STATE_ORDER: Record<FinanceState, number> = { debt: 0, waiting: 1, paid: 2, overpaid: 3 };
const OCCUPANCY: Record<UnitFinance["occupancyStatus"], string> = {
  RENTED: "Nuomojamas",
  SOLD: "Parduotas",
  VACANT: "Parduodamas",
};

const sectionOf = (u: UnitFinance) =>
  /^[A-Za-zĄČĘĖĮŠŲŪŽąčęėįšųūž]/.exec(u.projectNumber?.trim() ?? "")?.[0].toUpperCase() ?? null;
const naturalCompare = (a: string, b: string) => a.localeCompare(b, "lt", { numeric: true, sensitivity: "base" });
const unitLabel = (u: UnitFinance) => u.projectNumber ?? `Butas ${u.number}`;
const monthLabel = (year: number, month: number) => `${MONTHS_LT[month - 1]} ${year}`;

type SortKey = "projectNumber" | "balance" | "state";

export function FinanceView({
  kind,
  rentEnabled,
  buildingId,
  companies,
  companyId,
  units,
  months,
  unassigned,
  unassignedPayments,
  canManageFinance,
  canAddPayments,
}: {
  kind: InvoiceKindValue;
  rentEnabled: boolean;
  buildingId: string;
  companies: Array<{ id: string; name: string }>;
  companyId: string | null;
  units: UnitFinance[];
  months: MonthTotals[];
  unassigned: { count: number; milli: number };
  unassignedPayments: OpenPayment[];
  canManageFinance: boolean;
  canAddPayments: boolean;
}) {
  const [section, setSection] = useState("all");
  const [state, setState] = useState<"all" | FinanceState>("all");
  const [onlyInvoiced, setOnlyInvoiced] = useState(true);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "projectNumber", dir: 1 });
  const [openId, setOpenId] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const companyName = companies.find((c) => c.id === companyId)?.name ?? "";
  const router = useRouter();
  const searchParams = useSearchParams();
  const rentMode = kind === "RENT";
  const setKind = (k: InvoiceKindValue) => {
    const q = new URLSearchParams(searchParams.toString());
    if (k === "RENT") q.set("kind", "rent");
    else q.delete("kind");
    router.push(`?${q}`, { scroll: false });
  };

  const withHistory = units.filter((u) => u.accounts.some((a) => a.entries.length > 0) || u.issueInvoice);
  // Every owner's/tenant's account counts, previous ones included.
  const allAccounts = withHistory.flatMap((u) => u.accounts);
  const debt = allAccounts.filter((a) => a.balanceMilli > 0).reduce((s, a) => s + a.balanceMilli, 0);
  const overdue = allAccounts.filter((a) => a.state === "debt");
  const overdueMilli = overdue.reduce((s, a) => s + a.balanceMilli - a.notDueMilli, 0);
  // The month before last: how much of its invoices is paid (last month's payments
  // only come in this month). An account's debt sits on its newest invoices first
  // (payments clear the oldest), so the month's unpaid part is what the account
  // still owes beyond its later invoices, up to that month's.
  const periodKey = (p: string) => Number(p.slice(0, 4)) * 12 + Number(p.slice(5, 7)) - 1;
  const invoiceKeys = [
    ...new Set(allAccounts.flatMap((a) => a.entries.filter((e) => e.kind === "invoice" && e.edit.period).map((e) => periodKey(e.edit.period!)))),
  ].sort((x, y) => y - x);
  // By the calendar, the same for every company: two months back (in December, October),
  // or the latest invoiced month before that.
  const today = new Date();
  const lastKey = invoiceKeys.find((k) => k <= today.getFullYear() * 12 + today.getMonth() - 2) ?? -1;
  const lastMonth = allAccounts.reduce(
    (t, a) => {
      let inv = 0;
      let later = 0;
      for (const e of a.entries) {
        if (e.kind !== "invoice" || !e.edit.period) continue;
        const k = periodKey(e.edit.period);
        if (k === lastKey) inv += e.amountMilli;
        else if (k > lastKey) later += e.amountMilli;
      }
      if (inv <= 0) return t;
      const unpaid = Math.min(inv, Math.max(0, a.balanceMilli - Math.max(0, later)));
      return { inv: t.inv + inv, unpaid: t.unpaid + unpaid, payers: t.payers + 1, unpaidPayers: t.unpaidPayers + (unpaid > 0 ? 1 : 0) };
    },
    { inv: 0, unpaid: 0, payers: 0, unpaidPayers: 0 }
  );
  const lastPaidPct = lastMonth.inv > 0 ? Math.round(((lastMonth.inv - lastMonth.unpaid) / lastMonth.inv) * 100) : null;
  // The biggest debts, previous owners' and tenants' included.
  const topDebtors = withHistory
    .flatMap((u) => u.accounts.filter((a) => a.balanceMilli > 0).map((a) => ({ unit: u, account: a })))
    .sort((x, y) => y.account.balanceMilli - x.account.balanceMilli)
    .slice(0, 3);
  const recent = months.slice(-12).reverse();
  const maxMonth = Math.max(1, ...recent.map((m) => Math.max(m.invoicedMilli, m.paidMilli)));
  const last12 = recent.reduce((a, m) => ({ inv: a.inv + m.invoicedMilli, paid: a.paid + m.paidMilli }), { inv: 0, paid: 0 });

  const sections = useMemo(
    () => [...new Set(units.map(sectionOf).filter((x): x is string => x !== null))].sort(naturalCompare),
    [units]
  );

  const q = query.trim().toLowerCase();
  const rows = (onlyInvoiced ? withHistory : units)
    .filter(
      (u) =>
        (section === "all" || sectionOf(u) === section) &&
        (state === "all" || u.state === state) &&
        (!q || `${u.projectNumber ?? ""} ${u.number} ${u.ownerName ?? ""}`.toLowerCase().includes(q))
    )
    .sort((a, b) => {
      let d = 0;
      if (sort.key === "balance") d = a.balanceMilli - b.balanceMilli;
      if (sort.key === "state") d = STATE_ORDER[a.state] - STATE_ORDER[b.state];
      if (d === 0) d = naturalCompare(unitLabel(a), unitLabel(b)) * (sort.key === "projectNumber" ? 1 : sort.dir);
      return d * sort.dir;
    });

  const sortHeader = (key: SortKey, label: string) => (
    <button
      type="button"
      className="sort-btn"
      onClick={() => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : key === "balance" ? -1 : 1 }))}
    >
      {label}
      {sort.key !== key ? <SortIcon /> : sort.dir === 1 ? <SortUpIcon /> : <SortDownIcon />}
    </button>
  );

  const open = units.find((u) => u.id === openId) ?? null;

  return (
    <>
      <CompanyTabs companies={companies} activeId={companyId} label="Išrašytos sąskaitos"
        actions={canAddPayments && companyId && (
          <button type="button" className="btn primary" onClick={() => setPaying(true)} title="Grynais ar į kitą sąskaitą sumokėtas mokėjimas">
            <PlusIcon /> Mokėjimas
          </button>
        )}
      >
      {rentEnabled && (
        <div className="finance-kind">
          <KindSwitch kind={kind} onChange={setKind} />
          <span className="muted small-note">
            {rentMode ? "Nuomos sąskaitos ir mokėjimai už nuomą — tik nuomojami butai" : "Komunalinių paslaugų sąskaitos ir mokėjimai"}
          </span>
        </div>
      )}
      <div className="metrics four">
        <div className="metric">
          <div className="label">{rentMode ? "Nuomos skolos" : "Skolos iš viso"}</div>
          <strong style={{ color: debt > 0 ? "#c0392b" : undefined }}>{money(debt)}</strong>
          <div className="muted">
            Pradelsta: {money(overdueMilli)} · {overdue.length} mokėtojai
          </div>
          {unassigned.count > 0 && (
            <div className="muted">
              <a href="#unassigned">
                Nepriskirtų mokėjimų: {unassigned.count} ({money(unassigned.milli)})
              </a>
            </div>
          )}
        </div>
        <div className="metric">
          <div className="label">Per 12 mėn.</div>
          <strong>{money(last12.paid)}</strong>
          <div className="muted">gauta iš {money(last12.inv)} išrašytų</div>
        </div>
        <div className="metric">
          <div className="label">
            {lastKey >= 0 ? `${MONTHS_LT[lastKey % 12]} ${Math.floor(lastKey / 12)} sąskaitos` : "Paskutinio mėnesio sąskaitos"}
          </div>
          <strong>{lastPaidPct === null ? "—" : `${lastPaidPct} %`}</strong>
          {lastPaidPct !== null && (
            <div className="metric-bar" aria-hidden>
              <span style={{ width: `${lastPaidPct}%` }} />
            </div>
          )}
          <div className="muted">
            {lastPaidPct === null
              ? "Sąskaitų dar nėra"
              : `apmokėta ${money(lastMonth.inv - lastMonth.unpaid)} iš ${money(lastMonth.inv)}` +
                (lastMonth.unpaidPayers ? ` · ${lastMonth.unpaidPayers} iš ${lastMonth.payers} nesumokėjo` : "")}
          </div>
        </div>
        <div className="metric">
          <div className="label">Didžiausi skolininkai</div>
          {topDebtors.length === 0 ? (
            <div className="muted metric-empty">Skolų nėra</div>
          ) : (
            <ul className="metric-debtors">
              {topDebtors.map(({ unit: u, account: a }) => (
                <li key={`${u.id}|${a.id}`}>
                  <button type="button" className="unit-link" onClick={() => setOpenId(u.id)} title={a.name ?? undefined}>
                    {u.projectNumber ?? u.number}
                    {!a.current && <small> buv.</small>}
                  </button>
                  <span>{money(a.balanceMilli)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="panel">
        <div className="panel-title">
          <h3>Butų likučiai</h3>
          <span className="muted">Likutis = išrašytos sąskaitos − mokėjimai (+ pataisos)</span>
        </div>

        <div className="filters">
          <div className="field">
            <label htmlFor="fin-search">Paieška</label>
            <input
              id="fin-search"
              type="search"
              placeholder="Projektinis nr. arba savininkas"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {sections.length > 0 && (
            <div className="field">
              <label htmlFor="fin-korpusas">Korpusas</label>
              <select id="fin-korpusas" value={section} onChange={(e) => setSection(e.target.value)}>
                <option value="all">Visi korpusai</option>
                {sections.map((k) => (
                  <option key={k} value={k}>
                    {k} korpusas
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="field">
            <label htmlFor="fin-state">Būsena</label>
            <select id="fin-state" value={state} onChange={(e) => setState(e.target.value as typeof state)}>
              <option value="all">Visos būsenos</option>
              {(Object.keys(STATE_LABEL) as FinanceState[]).map((s) => (
                <option key={s} value={s}>
                  {STATE_LABEL[s]}
                </option>
              ))}
            </select>
          </div>
          <label className="check-inline">
            <input type="checkbox" checked={onlyInvoiced} onChange={(e) => setOnlyInvoiced(e.target.checked)} />
            Tik butai su sąskaitomis
          </label>
        </div>

        <div className="scroll">
          <table className="units-cards finance-cards">
            <thead>
              <tr>
                <th>{sortHeader("projectNumber", "Projektinis nr.")}</th>
                <th>{rentMode ? "Nuomininkas" : "Savininkas"}</th>
                <th>Paskutinė sąskaita</th>
                <th className="num">Išrašyta</th>
                <th className="num">Sumokėta</th>
                <th className="num">{sortHeader("balance", "Likutis")}</th>
                <th>{sortHeader("state", "Būsena")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ padding: 24, textAlign: "center" }}>
                    Pagal šį filtrą duomenų nėra.
                  </td>
                </tr>
              ) : (
                rows.map((u) => (
                  <tr
                    key={u.id}
                    className={`fin-${u.state} clickable-row`}
                    onClick={(e) => {
                      // The whole card opens the account; the name button stays for keyboard users.
                      if (!(e.target as HTMLElement).closest("button")) setOpenId(u.id);
                    }}
                  >
                    <td>
                      <button type="button" className="unit-link" onClick={() => setOpenId(u.id)} title="Sąskaitos ir mokėjimai">
                        {unitLabel(u)}
                      </button>
                      <div className="muted">{OCCUPANCY[u.occupancyStatus]}</div>
                    </td>
                    <td>
                      {u.ownerName ?? <span className="muted">—</span>}
                      {u.previousBalanceMilli !== 0 && (
                        <div className="muted small-note">
                          Ankstesnių {u.previousBalanceMilli > 0 ? "skola" : "permoka"}: {money(Math.abs(u.previousBalanceMilli))}
                        </div>
                      )}
                    </td>
                    <td>
                      {u.lastInvoice ? (
                        <>
                          {money(u.lastInvoice.grandTotalMilli)}
                          <div className="muted">
                            {u.lastInvoice.label} · {monthLabel(u.lastInvoice.year, u.lastInvoice.month).toLowerCase()}
                          </div>
                        </>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="num">{money(u.invoicedMilli)}</td>
                    <td className="num">{money(u.paidMilli)}</td>
                    <td className="num">
                      <strong className={u.balanceMilli > 0 ? "amount-debt" : u.balanceMilli < 0 ? "amount-credit" : undefined}>
                        {money(u.balanceMilli)}
                      </strong>
                    </td>
                    <td>
                      <span className={`pill fin-pill ${u.state}`}>{STATE_LABEL[u.state]}</span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <UnassignedPayments payments={unassignedPayments} units={units} canManageFinance={canManageFinance} />

      <div className="panel">
        <div className="panel-title">
          <h3>Pagal mėnesius</h3>
          <span className="muted">Sąskaitos pagal laikotarpį, mokėjimai pagal gavimo datą</span>
        </div>
        <div className="scroll">
          <table className="month-totals">
            <thead>
              <tr>
                <th>Mėnuo</th>
                <th className="num">Išrašyta</th>
                <th className="num">Gauta</th>
                <th aria-label="Palyginimas" />
              </tr>
            </thead>
            <tbody>
              {recent.length === 0 ? (
                <tr>
                  <td colSpan={4} className="muted" style={{ padding: 24, textAlign: "center" }}>
                    Finansinių duomenų dar nėra.
                  </td>
                </tr>
              ) : (
                recent.map((m) => (
                  <tr key={`${m.year}-${m.month}`}>
                    <td>{monthLabel(m.year, m.month)}</td>
                    <td className="num">{money(m.invoicedMilli)}</td>
                    <td className="num">{money(m.paidMilli)}</td>
                    <td className="month-bars">
                      <span className="bar invoiced" style={{ width: `${(m.invoicedMilli / maxMonth) * 100}%` }} />
                      <span className="bar paid" style={{ width: `${(m.paidMilli / maxMonth) * 100}%` }} />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="month-legend muted">
          <span>
            <span className="swatch invoiced" /> Išrašyta
          </span>
          <span>
            <span className="swatch paid" /> Gauta
          </span>
        </div>
      </div>

      {open && companyId && (
        <LedgerDialog
          kind={kind}
          rentEnabled={rentEnabled}
          unit={open}
          buildingId={buildingId}
          companyId={companyId}
          companyName={companyName}
          canManageFinance={canManageFinance}
          canAddPayments={canAddPayments}
          onClose={() => setOpenId(null)}
        />
      )}
      {paying && companyId && (
        <PaymentDialog
          buildingId={buildingId}
          companyId={companyId}
          companyName={companyName}
          units={units}
          kind={kind}
          rentEnabled={rentEnabled}
          onClose={() => setPaying(false)}
        />
      )}
    </CompanyTabs>
    </>
  );
}

const STATUS_ROLE: Record<UnitFinance["occupancyStatus"], string> = {
  RENTED: "Nuomininkas",
  SOLD: "Savininkas",
  VACANT: "Laisvas",
};

function periodText(a: OccupantAccount) {
  if (!a.from && !a.to) return "";
  if (!a.to) return `nuo ${a.from}`;
  return a.from ? `${a.from} – ${a.to}` : `iki ${a.to}`;
}

function LedgerDialog({
  kind,
  rentEnabled,
  unit,
  buildingId,
  companyId,
  companyName,
  canManageFinance,
  canAddPayments,
  onClose,
}: {
  kind: InvoiceKindValue;
  rentEnabled: boolean;
  unit: UnitFinance;
  buildingId: string;
  companyId: string;
  companyName: string;
  canManageFinance: boolean;
  canAddPayments: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [accountId, setAccountId] = useState<string | null>((unit.accounts.find((a) => a.current) ?? unit.accounts[0]).id);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ url: string; title: string } | null>(null);
  const [paying, setPaying] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const account = unit.accounts.find((a) => a.id === accountId) ?? unit.accounts[0];
  const multiple = unit.accounts.length > 1;

  async function moveKind(e: LedgerEntry) {
    const to = kind === "RENT" ? "UTILITIES" : "RENT";
    if (!confirm(`Perkelti mokėjimą ${e.dateLabel} ${money(-e.amountMilli)} į ${to === "RENT" ? "nuomos" : "komunalinių"} sąskaitą?`)) return;
    setBusy(true);
    const r = await setPaymentKindAction(e.id, to);
    setBusy(false);
    if (r.error) alert(r.error);
    else router.refresh();
  }

  async function removeEntry(e: LedgerEntry) {
    const what = e.kind === "invoice" ? "sąskaitą" : e.kind === "adjustment" ? "likučio pataisą" : "mokėjimą";
    const extra = e.bank ? "\n\nBanko mokėjimas bus pažymėtas „Ne mūsų“ (liks banko išraše)." : "";
    if (!confirm(`Ištrinti ${what} ${e.dateLabel} ${money(Math.abs(e.amountMilli))}?${extra}`)) return;
    setBusy(true);
    const r = await deleteLedgerEntryAction(e.kind, e.id);
    setBusy(false);
    if (r.error) alert(r.error);
    else router.refresh();
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (paying) return; // the payment dialog closes itself
      if (preview) setPreview(null);
      else onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, preview, paying]);

  const entries = [...account.entries].reverse();

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal ledger-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ledger-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <h3 id="ledger-title">
              {unitLabel(unit)}
              {kind === "RENT" ? " · nuoma" : ""}
            </h3>
            <div className="muted">
              {account.name ?? "Savininkas nenurodytas"} · {STATUS_ROLE[account.occupancyStatus]}
              {periodText(account) && ` · ${periodText(account)}`}
            </div>
          </div>
          <div className="ledger-actions">
            {canAddPayments && (
              <button type="button" className="btn small primary" onClick={() => setPaying(true)} title="Įvesti mokėjimą ranka">
                <PlusIcon /> Mokėjimas
              </button>
            )}
            <button type="button" className="link-btn" onClick={onClose} aria-label="Uždaryti">
              <CloseIcon />
            </button>
          </div>
        </div>

        {multiple && (
          <div className="occupant-tabs" role="tablist" aria-label="Savininkas / nuomininkas">
            {unit.accounts.map((a) => (
              <button
                key={a.id ?? "unit"}
                type="button"
                role="tab"
                aria-selected={a.id === account.id}
                className={`occupant-tab ${a.id === account.id ? "active" : ""}`}
                onClick={() => setAccountId(a.id)}
              >
                <strong>{a.name ?? "—"}</strong>
                <span className="muted">
                  {STATUS_ROLE[a.occupancyStatus]}
                  {periodText(a) && ` · ${periodText(a)}`}
                </span>
                <span className={a.balanceMilli > 0 ? "amount-debt" : a.balanceMilli < 0 ? "amount-credit" : "muted"}>
                  {money(a.balanceMilli)}
                </span>
              </button>
            ))}
          </div>
        )}

        <div className="ledger-summary">
          <div>
            <span className="muted">Išrašyta</span>
            <strong>{money(account.invoicedMilli)}</strong>
          </div>
          <div>
            <span className="muted">Sumokėta</span>
            <strong>{money(account.paidMilli)}</strong>
          </div>
          <div>
            <span className="muted">Likutis</span>
            <strong className={account.balanceMilli > 0 ? "amount-debt" : account.balanceMilli < 0 ? "amount-credit" : undefined}>
              {money(account.balanceMilli)}
            </strong>
          </div>
        </div>

        <div className="ledger-scroll">
          <table className="ledger-table">
            <thead>
              <tr>
                <th>Data</th>
                <th>Įrašas</th>
                <th className="num">Suma</th>
                <th className="num">Likutis</th>
              </tr>
            </thead>
            <tbody>
              {entries.length === 0 ? (
                <tr>
                  <td colSpan={4} className="muted" style={{ textAlign: "center", padding: 16 }}>
                    Įrašų nėra.
                  </td>
                </tr>
              ) : (
                entries.map((e) => (
                  <tr key={e.id} className={`ledger-${e.kind}`}>
                    <td>{e.dateLabel}</td>
                    <td>
                      {e.pdfUrl ? (
                        <a
                          href={e.pdfUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="pdf-link"
                          title="Peržiūrėti sąskaitą (PDF)"
                          onClick={(ev) => {
                            // Ctrl/⌘-click still opens a new tab.
                            if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.button !== 0) return;
                            ev.preventDefault();
                            setPreview({ url: e.pdfUrl!, title: `${e.dateLabel} ${e.label}` });
                          }}
                        >
                          {e.label}
                        </a>
                      ) : (
                        e.label
                      )}
                      {(canManageFinance || (canAddPayments && e.manual)) && editing !== e.id && (
                        <span className="row-tools">
                          {canManageFinance && (
                            <button
                              type="button"
                              className="icon-btn"
                              title="Taisyti eilutę"
                              aria-label={`Taisyti ${e.label}`}
                              onClick={() => setEditing(e.id)}
                            >
                              <EditIcon />
                            </button>
                          )}
                          <button
                            type="button"
                            className="icon-btn"
                            title={e.bank ? "Pašalinti (banko mokėjimas pažymimas „Ne mūsų“)" : "Ištrinti eilutę"}
                            aria-label={`Ištrinti ${e.label}`}
                            disabled={busy}
                            onClick={() => void removeEntry(e)}
                          >
                            <TrashIcon />
                          </button>
                        </span>
                      )}
                      {rentEnabled && (canAddPayments || canManageFinance) && e.kind === "payment" && (
                        <span className="row-tools">
                          <button
                            type="button"
                            className="link-btn small-note"
                            title={kind === "RENT" ? "Šis mokėjimas — už komunalines paslaugas" : "Šis mokėjimas — už nuomą"}
                            disabled={busy}
                            onClick={() => void moveKind(e)}
                          >
                            {kind === "RENT" ? "→ komunalinės" : "→ nuoma"}
                          </button>
                        </span>
                      )}
                      {editing === e.id && <LedgerEntryForm entry={e} accounts={multiple ? unit.accounts : []} onDone={() => setEditing(null)} />}
                      {e.note && <div className="muted small-note">{e.note}</div>}
                    </td>
                    <td className="num">{e.amountMilli > 0 ? money(e.amountMilli) : `− ${money(-e.amountMilli)}`}</td>
                    <td className="num">{money(e.balanceMilli)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
      {preview && <PdfPreview {...preview} onClose={() => setPreview(null)} />}
      {paying && (
        <PaymentDialog
          buildingId={buildingId}
          companyId={companyId}
          companyName={companyName}
          units={[unit]}
          unitId={unit.id}
          kind={kind}
          rentEnabled={rentEnabled}
          onClose={() => setPaying(false)}
        />
      )}
    </div>
  );
}

/** Inline correction of a whole ledger row. */
function LedgerEntryForm({ entry, accounts, onDone }: { entry: LedgerEntry; accounts: OccupantAccount[]; onDone: () => void }) {
  const router = useRouter();
  const [v, setV] = useState({ ...entry.edit, number: entry.invoice?.number ?? "" });
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const set = (k: keyof typeof v) => (ev: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: ev.target.value });
  // Who it falls to by default: whoever lived there in the invoice's month / on the payment day.
  const month = (entry.kind === "invoice" ? v.period : v.date.slice(0, 7)) ?? "";
  const byPeriod = accounts.find((a) => a.id && (!a.from || a.from <= month) && (!a.to || month <= a.to));
  const onKeyDown = (ev: React.KeyboardEvent) => {
    if (ev.key === "Escape") {
      ev.stopPropagation();
      onDone();
    }
  };

  function save(ev: React.FormEvent) {
    ev.preventDefault();
    startTransition(async () => {
      const r = await updateLedgerEntryAction(entry.kind, entry.id, v);
      if (r.error) {
        setError(r.error);
        return;
      }
      router.refresh();
      onDone();
    });
  }

  return (
    <form className="invoice-edit" onSubmit={save} onClick={(ev) => ev.stopPropagation()} onKeyDown={onKeyDown}>
      {entry.kind === "invoice" && (
        <>
          <label>
            <span>Numeris</span>
            <input name="number" autoFocus placeholder="ROM-1641" value={v.number} onChange={set("number")} />
          </label>
          <label>
            <span>Už mėnesį</span>
            <input type="month" value={v.period ?? ""} onChange={set("period")} />
          </label>
        </>
      )}
      <label>
        <span>{entry.kind === "invoice" ? "Išrašyta" : "Data"}</span>
        <input type="date" value={v.date} onChange={set("date")} required={entry.kind !== "invoice"} />
      </label>
      <label>
        <span>Suma, €</span>
        <input name="amount" inputMode="decimal" autoFocus={entry.kind !== "invoice"} value={v.amount} onChange={set("amount")} required />
      </label>
      {entry.kind !== "invoice" && (
        <label className="wide">
          <span>{entry.kind === "payment" ? "Mokėtojas" : "Priežastis"}</span>
          <input value={v.text} onChange={set("text")} />
        </label>
      )}
      {accounts.length > 1 && (
        <label className="wide">
          <span>{entry.kind === "invoice" ? "Kieno sąskaita" : entry.kind === "payment" ? "Kieno mokėjimas" : "Kieno likutis"}</span>
          <select value={v.occupantId ?? ""} onChange={(ev) => setV({ ...v, occupantId: ev.target.value || null })}>
            <option value="">Pagal laikotarpį{byPeriod?.name ? ` — ${byPeriod.name}` : ""}</option>
            {accounts
              .filter((a) => a.id)
              .map((a) => (
                <option key={a.id} value={a.id!}>
                  {a.name ?? "—"}
                  {periodText(a) && ` (${periodText(a)})`}
                </option>
              ))}
          </select>
        </label>
      )}
      {entry.kind === "payment" && (
        <label className="wide">
          <span>Paskirtis / pastaba</span>
          <input value={v.note} onChange={set("note")} />
        </label>
      )}
      <div className="invoice-edit-actions">
        <button type="submit" className="btn small primary" disabled={pending}>
          Išsaugoti
        </button>
        <button type="button" className="btn small" onClick={onDone}>
          Atšaukti
        </button>
      </div>
      {error && <p className="auth-error">{error}</p>}
    </form>
  );
}

function PdfPreview({ url, title, onClose }: { url: string; title: string; onClose: () => void }) {
  const [loaded, setLoaded] = useState(false);
  return (
    <div
      className="modal-backdrop pdf-preview-backdrop"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <div className="modal pdf-preview" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{title}</h3>
          <div className="pdf-preview-actions">
            <a href={`${url}?download=1`} className="btn pdf-download">
              Atsisiųsti
            </a>
            <a href={url} target="_blank" rel="noreferrer" className="btn">
              Naujame lange
            </a>
            <button type="button" className="link-btn" onClick={onClose} aria-label="Uždaryti peržiūrą">
              <CloseIcon />
            </button>
          </div>
        </div>
        <div className="pdf-preview-frame">
          {!loaded && <div className="muted pdf-preview-loading">Kraunama sąskaita…</div>}
          <iframe src={url} title={title} onLoad={() => setLoaded(true)} />
        </div>
      </div>
    </div>
  );
}
