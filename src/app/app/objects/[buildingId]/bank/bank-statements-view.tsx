"use client";

import { CompanyTabs } from "@/components/company-tabs";
import { MonthPicker } from "@/components/month-picker";
import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { UploadIcon } from "@/components/icons";
import type { StatementSummary } from "@/lib/bank/statements";
import { statementPeriod } from "@/lib/bank/period";
import { BankImportDialog } from "../finance/bank-import-dialog";

const moneyFmt = new Intl.NumberFormat("lt-LT", { style: "currency", currency: "EUR" });
const money = (milli: number) => moneyFmt.format(milli / 1000);
const dateTime = (iso: string) =>
  new Intl.DateTimeFormat("lt-LT", { timeZone: "Europe/Vilnius", dateStyle: "short", timeStyle: "short" }).format(new Date(iso));

/** Every uploaded bank statement of the company: open one to see the original next to what was read. */
export function BankStatementsView({
  buildingId,
  companies,
  companyId,
  statements,
  canManage,
}: {
  buildingId: string;
  companies: Array<{ id: string; name: string }>;
  companyId: string | null;
  statements: StatementSummary[];
  canManage: boolean;
}) {
  const router = useRouter();
  const [importing, setImporting] = useState(false);
  const company = companies.find((c) => c.id === companyId);
  const [query, setQuery] = useState("");
  const [period, setPeriod] = useState("");
  const open = statements.reduce((s, x) => s + x.unassigned, 0);
  // Months with a statement get a dot in the calendar.
  const months = useMemo(() => [...new Set(statements.flatMap((s) => (s.dateFrom ? [s.dateFrom.slice(0, 7), (s.dateTo ?? s.dateFrom).slice(0, 7)] : [])))], [statements]);
  const q = query.trim().toLowerCase();
  const shown = statements.filter((s) => {
    if (period) {
      // A year ("2026") or a month ("2026-10"): the statement's period touches it.
      const from = (s.dateFrom ?? "").slice(0, period.length);
      const to = (s.dateTo ?? s.dateFrom ?? "").slice(0, period.length);
      if (!(from <= period && period <= to)) return false;
    }
    return !q || s.haystack.includes(q);
  });
  const href = (id: string) => `/app/objects/${buildingId}/bank/${id}`;

  return (
    <>
      <CompanyTabs companies={companies} activeId={companyId} label="Įmonės sąskaita"
        actions={canManage && company && (
          <button type="button" className="btn primary" onClick={() => setImporting(true)}>
            <UploadIcon /> Įkelti išrašą
          </button>
        )}
      >
      <div className="panel">
        <div className="panel-title">
          <h3>Įkelti banko išrašai</h3>
          <span className="muted">
            {statements.length} išr.
            {open > 0 && (
              <>
                {" · "}
                <Link href={`/app/objects/${buildingId}/finance${companyId && companyId !== companies[0]?.id ? `?company=${companyId}` : ""}#unassigned`}>
                  nepriskirtų mokėjimų: {open}
                </Link>
              </>
            )}
          </span>
        </div>
        {statements.length > 0 && (
          <div className="filters statement-filters">
            <div className="field">
              <label htmlFor="stmt-q">Paieška</label>
              <input
                id="stmt-q"
                type="search"
                placeholder="Mokėtojas, failas ar sąskaita"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <div className="field">
              <label>Laikotarpis</label>
              <MonthPicker value={period} onChange={setPeriod} allLabel="Visi laikotarpiai" allowYear marked={months} markedLabel="yra išrašas" />
            </div>
            {(q || period) && (
              <span className="muted statement-found">
                Rasta: {shown.length} iš {statements.length}
              </span>
            )}
          </div>
        )}
        <div className="scroll">
          <table className="ledger-table statements-table">
            <thead>
              <tr>
                <th>Laikotarpis</th>
                <th>Failas</th>
                <th>Sąskaita</th>
                <th className="num">Eilučių</th>
                <th className="num">Įrašyta</th>
                <th className="num">Suma</th>
                <th>Įkėlė</th>
              </tr>
            </thead>
            <tbody>
              {statements.length === 0 && (
                <tr>
                  <td colSpan={7} className="muted" style={{ padding: 20, textAlign: "center" }}>
                    Dar neįkelta nė vieno išrašo.{canManage && company ? " Spauskite „Įkelti išrašą“." : ""}
                  </td>
                </tr>
              )}
              {statements.length > 0 && shown.length === 0 && (
                <tr>
                  <td colSpan={7} className="muted" style={{ padding: 20, textAlign: "center" }}>
                    Pagal paiešką išrašų nerasta.
                  </td>
                </tr>
              )}
              {shown.map((s) => (
                <tr key={s.id} className="billing-row" onClick={() => router.push(href(s.id))}>
                  <td className="nowrap">
                    <Link href={href(s.id)} className="unit-link">
                      {statementPeriod(s.dateFrom, s.dateTo)}
                    </Link>
                  </td>
                  <td className="statement-file">
                    {s.fileName}
                    {s.elsewhere && <div className="muted small-note">įkeltas kitame objekte</div>}
                  </td>
                  <td className="nowrap muted">{s.account ?? "—"}</td>
                  <td className="num">{s.lines}</td>
                  <td className="num">
                    {s.recorded}
                    {s.unassigned > 0 && <div className="small-note billing-warn">nepriskirta {s.unassigned}</div>}
                  </td>
                  <td className="num">{money(s.totalMilli)}</td>
                  <td>
                    {dateTime(s.createdAt)}
                    <div className="muted small-note">{s.uploadedByName}</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {importing && company && (
        <BankImportDialog buildingId={buildingId} companyId={company.id} companyName={company.name} onClose={() => setImporting(false)} />
      )}
    </CompanyTabs>
    </>
  );
}
