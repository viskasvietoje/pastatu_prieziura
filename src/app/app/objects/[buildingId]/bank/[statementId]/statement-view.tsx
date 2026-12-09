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
  splitPaymentAction,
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
  /** The unit its (first) payment is in. */
  unitId: string | null;
  /** Split among units: a part per unit. */
  parts: Array<{ unitId: string | null; label: string; owner: string | null; amountMilli: number }> | null;
  /** Recorded from this statement into this building: can be (re)assigned here. */
  own: boolean;
  unit: string | null;
  owner: string | null;
  earlierStatement: { id: string; fileName: string } | null;
};

/** A unit to choose; its owner and last invoice help to split an owner's payment for two flats. */
export type StatementUnit = { id: string; label: string; owner?: string | null; lastInvoiceMilli?: number | null; lastPayableMilli?: number | null };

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
  units: StatementUnit[];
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
  const [splitting, setSplitting] = useState<string | null>(null);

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
                  {l.parts ? (
                    <div className="small-note sl-parts">
                      {l.parts.map((p, i) => (
                        <div key={i}>
                          <strong>{p.label}</strong> {money(p.amountMilli)}
                          {p.owner ? <span className="muted"> — {p.owner}</span> : null}
                        </div>
                      ))}
                    </div>
                  ) : (
                    l.unit && (
                      <div className="small-note">
                        <strong>{l.unit}</strong>
                        {l.owner ? ` — ${l.owner}` : ""}
                      </div>
                    )
                  )}
                  {canManage && l.own && (l.state === "assigned" || (l.state === "open" && l.parts)) && splitting !== l.key && (
                    <div className="small-note">
                      {!l.parts && sameOwner(l, units).length > 0 && (
                        <span className="split-hint">Savininkas turi ir {sameOwner(l, units).map((u) => u.label.split(" — ")[0]).join(", ")} · </span>
                      )}
                      <button type="button" className="link-btn" onClick={() => setSplitting(l.key)}>
                        {l.parts ? "Keisti padalijimą" : "Padalinti butams"}
                      </button>
                    </div>
                  )}
                  {splitting === l.key && l.paymentId && (
                    <SplitEditor
                      line={l}
                      units={units}
                      onCancel={() => setSplitting(null)}
                      onSaved={(text) => {
                        setSplitting(null);
                        setNotice({ text });
                        router.refresh();
                      }}
                    />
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

// An owner's name, also when written with the flat („Nina Sharovara C2-44“).
const fold = (s: string | null | undefined) =>
  (s ?? "")
    .replace(/\b[A-Z]\d-\d+\b/gi, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
/** The other flats of the owner of the line's unit. */
const sameOwner = (l: StatementLine, units: StatementUnit[]) => {
  const owner = units.find((u) => u.id === l.unitId)?.owner;
  return owner ? units.filter((u) => u.id !== l.unitId && fold(u.owner) === fold(owner)) : [];
};
const eurText = (milli: number) => (milli / 1000).toFixed(2).replace(".", ",");
const parseEur = (raw: string) => {
  const n = Number(raw.replace(/\s/g, "").replace(",", "."));
  return raw.trim() && Number.isFinite(n) ? Math.round(n * 100) * 10 : null;
};

/**
 * One payment for several units (an owner of two flats): the parts proposed from
 * the owner's other flats and their last invoices, checked and saved by hand.
 */
function SplitEditor({
  line,
  units,
  onCancel,
  onSaved,
}: {
  line: StatementLine;
  units: StatementUnit[];
  onCancel: () => void;
  onSaved: (text: string) => void;
}) {
  const [rows, setRows] = useState(() => {
    if (line.parts) return line.parts.map((p) => ({ unitId: p.unitId ?? "", amount: eurText(p.amountMilli) }));
    const first = units.find((u) => u.id === line.unitId);
    // The owner's other flats here.
    const others = first?.owner ? units.filter((u) => u.id !== first.id && fold(u.owner) === fold(first.owner)) : [];
    const chosen = [first, ...others].filter((u): u is StatementUnit => !!u);
    const fits = (pick: (u: StatementUnit) => number | null | undefined) =>
      chosen.length > 1 && chosen.every((u) => pick(u) != null && pick(u)! > 0) && chosen.reduce((a, u) => a + pick(u)!, 0) === line.amountMilli;
    const by = fits((u) => u.lastInvoiceMilli) ? "lastInvoiceMilli" : fits((u) => u.lastPayableMilli) ? "lastPayableMilli" : null;
    if (by) return chosen.map((u) => ({ unitId: u.id, amount: eurText(u[by]!) }));
    return [
      { unitId: line.unitId ?? "", amount: eurText(line.amountMilli) },
      ...(others.length ? others : [null]).map((u) => ({ unitId: u?.id ?? "", amount: "" })),
    ];
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();
  const amounts = rows.map((r) => parseEur(r.amount));
  const left = line.amountMilli - amounts.reduce<number>((a, x) => a + (x ?? 0), 0);
  const ready = rows.every((r, i) => r.unitId && amounts[i] !== null && amounts[i]! > 0) && left === 0;
  const set = (i: number, patch: Partial<(typeof rows)[number]>) => setRows((xs) => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  function save() {
    startSaving(async () => {
      const r = await splitPaymentAction(
        line.paymentId!,
        rows.map((x, i) => ({ unitId: x.unitId, amountMilli: amounts[i]! })),
      );
      if (r.error) setError(r.error);
      else onSaved(rows.length > 1 ? `✓ ${line.payer || "Mokėjimas"} padalintas ${rows.length} butams` : `✓ ${line.payer || "Mokėjimas"} priskirtas vienam butui`);
    });
  }

  return (
    <div className="split-editor">
      {rows.map((r, i) => (
        <div className="split-row" key={i}>
          <select aria-label={`Butas ${i + 1}`} value={r.unitId} onChange={(e) => set(i, { unitId: e.target.value })}>
            <option value="">Pasirinkite butą…</option>
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.label}
              </option>
            ))}
          </select>
          <input
            aria-label={`Suma ${i + 1}`}
            type="text"
            inputMode="decimal"
            placeholder="0,00"
            value={r.amount}
            onChange={(e) => {
              const amount = e.target.value;
              const v = parseEur(amount);
              // Two units: the other one gets the rest.
              if (rows.length === 2 && v !== null && v >= 0 && v <= line.amountMilli) {
                setRows((xs) => xs.map((x, j) => (j === i ? { ...x, amount } : { ...x, amount: eurText(line.amountMilli - v) })));
              } else set(i, { amount });
            }}
          />
          <span className="muted">€</span>
          {rows.length > 1 && (
            <button type="button" className="link-btn" aria-label="Pašalinti" onClick={() => setRows((xs) => xs.filter((_, j) => j !== i))}>
              ×
            </button>
          )}
        </div>
      ))}
      <div className="split-foot">
        <button type="button" className="btn small" onClick={() => setRows((xs) => [...xs, { unitId: "", amount: left > 0 ? eurText(left) : "" }])}>
          + Butas
        </button>
        <span className={left === 0 ? "muted" : "split-left"}>
          {left === 0 ? `Iš viso ${money(line.amountMilli)}` : `Liko paskirstyti ${money(left)}`}
        </span>
        <button type="button" className="btn small primary" disabled={!ready || saving} onClick={save}>
          {saving ? "Saugoma…" : "Išsaugoti"}
        </button>
        <button type="button" className="btn small" onClick={onCancel}>
          Atšaukti
        </button>
      </div>
      {error && <div className="notice error">{error}</div>}
    </div>
  );
}
