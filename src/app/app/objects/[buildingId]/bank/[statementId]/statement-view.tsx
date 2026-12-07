"use client";

import { statementPeriod } from "@/lib/bank/period";
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { assignPaymentUnitAction, ignorePaymentAction, recordStatementRowAction } from "@/lib/actions/bank-actions";

const moneyFmt = new Intl.NumberFormat("lt-LT", { style: "currency", currency: "EUR" });
const money = (milli: number) => moneyFmt.format(milli / 1000);
const dateTime = (iso: string) =>
  new Intl.DateTimeFormat("lt-LT", { timeZone: "Europe/Vilnius", dateStyle: "short", timeStyle: "short" }).format(new Date(iso));

export type StatementLine = {
  key: string;
  date: string;
  payer: string;
  amountMilli: number;
  /** What became of the line, now. */
  state: "assigned" | "open" | "ignored" | "earlier" | "skipped" | "removed";
  reason: string | null;
  /** Not recorded: the unit it would go to (chosen at upload / recognised payer). */
  suggestedUnitId: string | null;
  paymentId: string | null;
  /** Recorded from this statement into this building: can be (re)assigned here. */
  own: boolean;
  unit: string | null;
  owner: string | null;
  earlierStatement: { id: string; fileName: string } | null;
};

const STATE: Record<StatementLine["state"], { label: string; cls: string }> = {
  assigned: { label: "Priskirta", cls: "paid" },
  open: { label: "Nepriskirta", cls: "waiting" },
  ignored: { label: "Ne mūsų", cls: "muted" },
  earlier: { label: "Jau buvo įkelta", cls: "muted" },
  skipped: { label: "Neįrašyta", cls: "muted" },
  removed: { label: "Ištrinta", cls: "muted" },
};

export function StatementView({
  buildingId,
  statement: s,
  lines,
  units,
  canManage,
}: {
  buildingId: string;
  statement: {
    id: string;
    fileName: string;
    companyName: string;
    account: string | null;
    dateFrom: string | null;
    dateTo: string | null;
    createdAt: string;
    updatedAt: string;
    uploadedByName: string;
    skipped: number;
    sizeBytes: number;
    hasPdf: boolean;
  };
  lines: StatementLine[];
  units: Array<{ id: string; label: string }>;
  canManage: boolean;
}) {
  const router = useRouter();
  const [filter, setFilter] = useState<"all" | StatementLine["state"]>("all");
  const [unitOf, setUnitOf] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [pending, startTransition] = useTransition();
  const pdf = `/app/bank-statements/${s.id}/pdf`;

  const count = (st: StatementLine["state"]) => lines.filter((l) => l.state === st).length;
  const sum = (st: StatementLine["state"][]) => lines.filter((l) => st.includes(l.state)).reduce((a, l) => a + l.amountMilli, 0);
  const shown = filter === "all" ? lines : lines.filter((l) => l.state === filter);
  const tabs = (["assigned", "open", "ignored", "earlier", "skipped", "removed"] as const).filter((k) => count(k) > 0);

  function assign(l: StatementLine) {
    const unitId = unitOf[l.key];
    if (!l.paymentId || !unitId) return;
    startTransition(async () => {
      const r = await assignPaymentUnitAction(l.paymentId!, unitId);
      if (r.error) setNotice({ text: r.error, error: true });
      else {
        setNotice({ text: `✓ ${l.payer || "Mokėjimas"} priskirtas${r.also ? ` (dar ${r.also} to paties mokėtojo)` : ""}` });
        router.refresh();
      }
    });
  }
  function record(l: StatementLine) {
    const unitId = unitOf[l.key] ?? l.suggestedUnitId ?? "";
    startTransition(async () => {
      const r = await recordStatementRowAction(s.id, l.key, unitId || null);
      if (r.error) setNotice({ text: r.error, error: true });
      else {
        const u = units.find((x) => x.id === unitId);
        setNotice({ text: `✓ ${l.payer || "Mokėjimas"} įrašytas${u ? ` → ${u.label}` : " (nepriskirtas)"}` });
        router.refresh();
      }
    });
  }
  function ignore(l: StatementLine, value: boolean) {
    if (!l.paymentId) return;
    startTransition(async () => {
      const r = await ignorePaymentAction(l.paymentId!, value);
      if (r.error) setNotice({ text: r.error, error: true });
      else {
        setNotice(null);
        router.refresh();
      }
    });
  }

  return (
    <>
      <div className="statement-head">
        <Link href={`/app/objects/${buildingId}/bank`} className="link-btn">
          ← Visi išrašai
        </Link>
        <div className="statement-title">
          <h2>{s.fileName}</h2>
          <div className="muted">
            {s.companyName}
            {s.account ? ` · ${s.account}` : ""}
            {s.dateFrom ? ` · ${statementPeriod(s.dateFrom, s.dateTo)}` : ""} · įkėlė {s.uploadedByName} {dateTime(s.createdAt)}
          </div>
        </div>
        {s.hasPdf && (
          <div className="finance-actions">
            <a className="btn" href={`${pdf}?download=1`}>
              Atsisiųsti originalą
            </a>
            <a className="btn" href={pdf} target="_blank" rel="noreferrer">
              Naujame lange
            </a>
          </div>
        )}
      </div>

      <div className="metrics">
        <div className="metric">
          <div className="label">Gauta mokėjimų</div>
          <strong>{lines.length}</strong>
          <div className="muted">
            {money(sum(["assigned", "open", "ignored", "earlier", "skipped", "removed"]))}
            {s.skipped > 0 ? ` · ${s.skipped} išlaidų / kitų eilučių praleista` : ""}
          </div>
        </div>
        <div className="metric">
          <div className="label">Priskirta butams</div>
          <strong style={{ color: "#248256" }}>{count("assigned")}</strong>
          <div className="muted">{money(sum(["assigned"]))}</div>
        </div>
        <div className="metric">
          <div className="label">Nepriskirta</div>
          <strong style={{ color: count("open") ? "#b07a00" : undefined }}>{count("open")}</strong>
          <div className="muted">
            {count("earlier")} jau buvo įkelta · {count("skipped")} neįrašyta · {count("ignored")} ne mūsų
          </div>
        </div>
      </div>

      <div className={`statement-split ${s.hasPdf ? "" : "no-pdf"}`}>
        {s.hasPdf && (
          <div className="panel statement-original">
            <div className="panel-title">
              <h3>Originalas</h3>
              <span className="muted">{(s.sizeBytes / 1024).toFixed(0)} KB</span>
            </div>
            <iframe src={pdf} title={`Banko išrašas ${s.fileName}`} />
          </div>
        )}
        <div className="panel">
          <div className="panel-title">
            <h3>Nuskaityta</h3>
            {notice ? (
              <span className={`notice ${notice.error ? "error" : "success"}`} role="status">
                {notice.text}
              </span>
            ) : (
              <span className="muted">Kas tapo kiekviena išrašo eilute</span>
            )}
          </div>
          {tabs.length > 1 && (
            <div className="filters">
              <div className="seg-tabs" role="tablist" aria-label="Būsena">
                <button type="button" role="tab" aria-selected={filter === "all"} className={filter === "all" ? "active" : ""} onClick={() => setFilter("all")}>
                  Visos <span>{lines.length}</span>
                </button>
                {tabs.map((k) => (
                  <button key={k} type="button" role="tab" aria-selected={filter === k} className={filter === k ? "active" : ""} onClick={() => setFilter(k)}>
                    {STATE[k].label} <span>{count(k)}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="scroll">
            <table className="ledger-table statement-lines">
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Mokėtojas</th>
                  <th className="num">Suma</th>
                  <th>Butas</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((l) => (
                  <tr key={l.key}>
                    <td className="nowrap">{l.date}</td>
                    <td className="bank-payer">{l.payer || <span className="muted">—</span>}</td>
                    <td className="num">{money(l.amountMilli)}</td>
                    <td>
                      <span className={`pill fin-pill ${STATE[l.state].cls}`}>{STATE[l.state].label}</span>
                      {l.unit && (
                        <div className="small-note">
                          <strong>{l.unit}</strong>
                          {l.owner ? ` — ${l.owner}` : ""}
                        </div>
                      )}
                      {l.state === "earlier" && (
                        <div className="muted small-note">
                          {l.earlierStatement ? (
                            <Link href={`/app/objects/${buildingId}/bank/${l.earlierStatement.id}`}>iš {l.earlierStatement.fileName}</Link>
                          ) : (
                            l.reason ?? "įvesta anksčiau"
                          )}
                        </div>
                      )}
                      {(l.state === "skipped" || l.state === "removed") && (
                        <div className="muted small-note">{l.state === "removed" ? "Mokėjimas vėliau ištrintas" : (l.reason ?? "Įkeliant nepažymėta")}</div>
                      )}
                      {canManage && (l.state === "skipped" || l.state === "removed") && (
                        <div className="unassigned-actions">
                          <select
                            aria-label="Butas"
                            value={unitOf[l.key] ?? l.suggestedUnitId ?? ""}
                            onChange={(e) => {
                              const v = e.target.value;
                              setUnitOf((m) => ({ ...m, [l.key]: v }));
                            }}
                          >
                            <option value="">Be buto (nepriskirtas)</option>
                            {units.map((u) => (
                              <option key={u.id} value={u.id}>
                                {u.label}
                              </option>
                            ))}
                          </select>
                          <button type="button" className="btn small primary" disabled={pending} onClick={() => record(l)}>
                            Įrašyti
                          </button>
                        </div>
                      )}
                      {canManage && l.own && l.state === "open" && (
                        <div className="unassigned-actions">
                          <select
                            aria-label="Butas"
                            value={unitOf[l.key] ?? ""}
                            onChange={(e) => {
                              const v = e.target.value;
                              setUnitOf((m) => ({ ...m, [l.key]: v }));
                            }}
                          >
                            <option value="">Pasirinkite butą…</option>
                            {units.map((u) => (
                              <option key={u.id} value={u.id}>
                                {u.label}
                              </option>
                            ))}
                          </select>
                          <button type="button" className="btn small primary" disabled={pending || !unitOf[l.key]} onClick={() => assign(l)}>
                            Priskirti
                          </button>
                          <button type="button" className="btn small" disabled={pending} onClick={() => ignore(l, true)}>
                            Ne mūsų
                          </button>
                        </div>
                      )}
                      {canManage && l.own && l.state === "ignored" && (
                        <div>
                          <button type="button" className="link-btn small-note" disabled={pending} onClick={() => ignore(l, false)}>
                            Grąžinti į nepriskirtus
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </>
  );
}
