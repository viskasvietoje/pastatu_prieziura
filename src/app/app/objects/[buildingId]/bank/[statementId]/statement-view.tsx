"use client";

import { statementPeriod } from "@/lib/bank/period";
import { spacedPayer } from "@/lib/bank/payer-name";
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  assignPaymentUnitAction,
  deleteStatementAction,
  ignorePaymentAction,
  moveStatementAction,
  recordStatementRowAction,
} from "@/lib/actions/bank-actions";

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
  moveTo = [],
  recorded = 0,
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
  /** Other companies it can be moved to (none once payments were recorded from it). */
  moveTo?: Array<{ id: string; label: string }>;
  /** Payments recorded from it (deleted with it). */
  recorded?: number;
}) {
  const router = useRouter();
  const [filter, setFilter] = useState<"all" | StatementLine["state"]>("all");
  const [unitOf, setUnitOf] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [pending, startTransition] = useTransition();
  const pdf = `/app/bank-statements/${s.id}/pdf`;
  const [moving, setMoving] = useState(false);
  const [moveId, setMoveId] = useState(moveTo[0]?.id ?? "");

  function remove() {
    const what = recorded
      ? `\n\nKartu bus ištrinti ir ${recorded} iš jo įrašyti mokėjimai (jie dings iš butų finansų).`
      : "";
    if (!confirm(`Ištrinti banko išrašą „${s.fileName}“?${what}`)) return;
    startTransition(async () => {
      const r = await deleteStatementAction(s.id);
      if (r.error) {
        setNotice({ text: r.error, error: true });
        return;
      }
      router.push(`/app/objects/${buildingId}/bank`);
    });
  }

  function move() {
    const target = moveTo.find((c) => c.id === moveId);
    if (!target || !confirm(`Perkelti išrašą „${s.fileName}“ į ${target.label}?`)) return;
    startTransition(async () => {
      const r = await moveStatementAction(s.id, target.id);
      if (r.error) {
        setNotice({ text: r.error, error: true });
        return;
      }
      router.push(`/app/objects/${r.buildingId}/bank/${r.statementId}`);
    });
  }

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
        <div className="finance-actions">
          {canManage && moveTo.length > 0 && !moving && (
            <button type="button" className="btn" onClick={() => setMoving(true)} title="Įkeltas ne prie tos įmonės">
              Perkelti į kitą įmonę
            </button>
          )}
          {moving && (
            <>
              <select className="btn" value={moveId} onChange={(e) => setMoveId(e.target.value)} aria-label="Į kurią įmonę">
                {moveTo.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
              <button type="button" className="btn primary" disabled={pending} onClick={move}>
                Perkelti
              </button>
              <button type="button" className="btn" onClick={() => setMoving(false)}>
                Atšaukti
              </button>
            </>
          )}
          {canManage && !moving && (
            <button type="button" className="btn danger" disabled={pending} onClick={remove}>
              Ištrinti išrašą
            </button>
          )}
          {s.hasPdf && (
            <>
              <a className="btn" href={`${pdf}?download=1`}>
                Atsisiųsti originalą
              </a>
              <a className="btn" href={pdf} target="_blank" rel="noreferrer">
                Naujame lange
              </a>
            </>
          )}
        </div>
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
          <ul className="statement-lines">
            {shown.map((l) => (
              <li key={l.key}>
                <div className="sl-main">
                  <span className="sl-date">{l.date}</span>
                  <span className="sl-payer">{l.payer ? spacedPayer(l.payer) : <span className="muted">—</span>}</span>
                  <span className="sl-amount">{money(l.amountMilli)}</span>
                </div>
                <div className="sl-sub">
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
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </>
  );
}
