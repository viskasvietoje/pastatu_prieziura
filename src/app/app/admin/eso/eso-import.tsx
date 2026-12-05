"use client";

import { useState } from "react";
import {
  applyEsoAction,
  parseEsoAction,
  saveEsoBillAction,
  type EsoBill,
  type EsoCheck,
  type EsoPreview,
  type EsoRow,
} from "@/lib/actions/eso-actions";
import { MONTHS_LT } from "@/lib/readings";

type Statement = Required<Pick<EsoPreview, "fileName">> & EsoPreview & { id: number };

const CHECK_LABEL: Record<EsoCheck, string> = {
  match: "Sutampa",
  mismatch: "Nesutampa",
  empty: "Sistemoje nėra",
  approved: "Jau patvirtinta",
  conflict: "Kitas parodymas",
};

/** Safe to select in bulk: values agree and nothing else looks off. */
const cleanMatch = (r: EsoRow) => r.check === "match" && !r.systemMeter && !r.warning;

const numFmt = new Intl.NumberFormat("lt-LT", { maximumFractionDigits: 3 });
const fmt = (n: number | null | undefined) => (n === null || n === undefined ? "—" : numFmt.format(n));
const period = (r: { year: number; month: number }) => `${MONTHS_LT[r.month - 1]} ${r.year}`;

const eurFmt = new Intl.NumberFormat("lt-LT", { style: "currency", currency: "EUR" });
const eur = (milli: number | null | undefined) => (milli === null || milli === undefined ? "—" : eurFmt.format(milli / 1000));

let nextId = 1;

export function EsoImport({
  buildings,
  defaultBuildingId,
}: {
  buildings: { id: string; name: string }[];
  defaultBuildingId: string;
}) {
  const [buildingId, setBuildingId] = useState(defaultBuildingId);
  const [statements, setStatements] = useState<Statement[]>([]);
  const [reading, setReading] = useState<string | null>(null);

  async function onFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    // One request per file keeps each upload well under the request size limit.
    for (const file of Array.from(files)) {
      setReading(file.name);
      const fd = new FormData();
      fd.append("pdf", file);
      let result: EsoPreview;
      try {
        result = await parseEsoAction(buildingId, fd);
      } catch {
        result = { error: "Nepavyko įkelti failo." };
      }
      setStatements((prev) => [{ ...result, fileName: result.fileName ?? file.name, id: nextId++ }, ...prev]);
    }
    setReading(null);
  }

  return (
    <>
      <div className="panel">
        <div className="filters">
          <div className="field">
            <label htmlFor="eso-building">Objektas</label>
            <select
              id="eso-building"
              value={buildingId}
              onChange={(e) => {
                setBuildingId(e.target.value);
                setStatements([]);
              }}
            >
              {buildings.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="eso-files">ESO skaičiuotės (PDF)</label>
            <input
              id="eso-files"
              type="file"
              accept="application/pdf,.pdf"
              multiple
              disabled={!buildingId || reading !== null}
              onChange={(e) => {
                void onFiles(e.target.files);
                e.target.value = "";
              }}
            />
          </div>
          {reading && <span className="muted">Skaitoma: {reading}…</span>}
        </div>
      </div>

      {statements.map((s) => (
        <StatementCard
          key={s.id}
          buildingId={buildingId}
          statement={s}
          onClose={() => setStatements((prev) => prev.filter((x) => x.id !== s.id))}
        />
      ))}
    </>
  );
}

function StatementCard({
  buildingId,
  statement,
  onClose,
}: {
  buildingId: string;
  statement: Statement;
  onClose: () => void;
}) {
  const [rows, setRows] = useState<EsoRow[]>(statement.rows ?? []);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [showUnmatched, setShowUnmatched] = useState(false);

  const keyOf = (r: EsoRow) => `${r.unitId}|${r.year}|${r.month}`;
  const counts = rows.reduce(
    (acc, r) => ({ ...acc, [r.check]: (acc[r.check] ?? 0) + 1 }),
    {} as Partial<Record<EsoCheck, number>>
  );
  const periods = [...new Set(rows.map(period))].join(", ");

  function toggle(key: string, on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  async function approve() {
    const items = rows.filter((r) => selected.has(keyOf(r)));
    if (items.length === 0) return;
    setSaving(true);
    setMessage(null);
    const result = await applyEsoAction(
      buildingId,
      statement.series ?? null,
      items.map(({ unitId, year, month, from, to, difference }) => ({ unitId, year, month, from, to, difference }))
    );
    setSaving(false);
    if (result.error) {
      setMessage({ ok: false, text: result.error });
      return;
    }
    const done = new Set(items.map(keyOf));
    setRows((prev) =>
      prev.map((r) =>
        done.has(keyOf(r)) ? { ...r, check: "approved", current: { value: r.to, legacy: false } } : r
      )
    );
    setSelected(new Set());
    setMessage({ ok: true, text: `Patvirtinta ir perrašyta: ${result.applied}.` });
  }

  if (statement.error) {
    return (
      <div className="panel eso-card">
        <div className="panel-title">
          <h3>{statement.fileName}</h3>
          <button type="button" className="btn small" onClick={onClose}>
            Uždaryti
          </button>
        </div>
        <div className="eso-message error">{statement.error}</div>
      </div>
    );
  }

  const selectable = rows.filter((r) => r.check !== "approved");
  const allSelected = selectable.length > 0 && selectable.every((r) => selected.has(keyOf(r)));

  return (
    <div className="panel eso-card">
      <div className="panel-title">
        <div>
          <h3>{statement.fileName}</h3>
          <div className="muted">
            {statement.series ? `Serija ${statement.series} · ` : ""}
            {periods}
          </div>
        </div>
        <div className="eso-summary">
          {(Object.keys(CHECK_LABEL) as EsoCheck[])
            .filter((c) => counts[c])
            .map((c) => (
              <span key={c} className={`eso-check ${c}`}>
                {CHECK_LABEL[c]}: {counts[c]}
              </span>
            ))}
          <button type="button" className="btn small" onClick={onClose}>
            Uždaryti
          </button>
        </div>
      </div>

      {statement.bill && <BillPanel buildingId={buildingId} bill={statement.bill} />}

      <div className="scroll">
        <table className="eso-table">
          <thead>
            <tr>
              <th>
                <input
                  type="checkbox"
                  aria-label="Pažymėti visus"
                  checked={allSelected}
                  disabled={selectable.length === 0}
                  onChange={(e) => setSelected(e.target.checked ? new Set(selectable.map(keyOf)) : new Set())}
                />
              </th>
              <th>Projektinis nr.</th>
              <th>Mėnuo</th>
              <th>Skaitliukas</th>
              <th className="num">Nuo</th>
              <th className="num">Iki</th>
              <th className="num">Skirtumas (ESO)</th>
              <th className="num">Sistemoje dabar</th>
              <th>Patikra</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const key = keyOf(r);
              const disabled = r.check === "approved";
              return (
                <tr key={key} className={selected.has(key) ? "selected" : undefined}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Patvirtinti ${r.unitLabel}`}
                      checked={selected.has(key)}
                      disabled={disabled}
                      onChange={(e) => toggle(key, e.target.checked)}
                    />
                  </td>
                  <td>
                    <strong>{r.unitLabel}</strong>
                  </td>
                  <td>{period(r)}</td>
                  <td className="eso-meter">
                    {r.meterNumber ?? "—"}
                    {r.systemMeter && <div className="eso-warn">Sistemoje: {r.systemMeter}</div>}
                  </td>
                  <td className="num">{fmt(r.from)}</td>
                  <td className="num">
                    <strong>{fmt(r.to)}</strong>
                  </td>
                  <td className="num">{fmt(r.difference)}</td>
                  <td className="num">
                    {fmt(r.current.value)}
                    {r.current.value !== null && (
                      <div className="muted small-note">{r.current.legacy ? "suvartojimas" : "parodymas"}</div>
                    )}
                  </td>
                  <td>
                    <span className={`eso-check ${r.check}`}>{CHECK_LABEL[r.check]}</span>
                    {r.warning && <div className="eso-warn">{r.warning}</div>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="foot">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn"
            disabled={!rows.some(cleanMatch)}
            onClick={() => setSelected(new Set(rows.filter(cleanMatch).map(keyOf)))}
            title="Tik sutampantys be įspėjimų; eilutes su kitu skaitliuku ar įspėjimu pažymėkite ranka"
          >
            Pažymėti sutampančius
          </button>
          <button type="button" className="btn primary" disabled={saving || selected.size === 0} onClick={approve}>
            {saving ? "Saugoma…" : `Patvirtinti ir perrašyti (${selected.size})`}
          </button>
        </div>
        {message && <span className={`eso-message ${message.ok ? "ok" : "error"}`}>{message.text}</span>}
      </div>

      {statement.unmatched && statement.unmatched.length > 0 && (
        <div className="eso-unmatched">
          <button type="button" className="link-btn" onClick={() => setShowUnmatched((v) => !v)}>
            {showUnmatched ? "▾" : "▸"} Nepriskirti objektai ({statement.unmatched.length}) — laiptinės, įvadai ar
            butai, kurių nėra šiame objekte
          </button>
          {showUnmatched && (
            <ul>
              {statement.unmatched.map((u) => (
                <li key={u.objectNr}>
                  <strong>{u.description}</strong>
                  <span className="muted">
                    {" "}
                    · Obj. {u.objectNr}
                    {u.meterNumber ? ` · ${u.meterNumber}` : ""}
                    {u.to !== null ? ` · iki ${fmt(u.to)}, skirtumas ${fmt(u.difference)}` : " · rodmenų nerasta"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** The statement's totals: checked against the month's ESO invoice; stores the kWh split. */
function BillPanel({ buildingId, bill }: { buildingId: string; bill: EsoBill }) {
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const s = bill.stored;

  async function save() {
    setSaving(true);
    setMessage(null);
    const { year, month, number, issueDate, netMilli, vatMilli, totalMilli, powerFeeNetMilli, apartmentsKwh, commonKwh, powerFees } = bill;
    const result = await saveEsoBillAction(buildingId, {
      year,
      month,
      number,
      issueDate,
      netMilli,
      vatMilli,
      totalMilli,
      powerFeeNetMilli,
      apartmentsKwh,
      commonKwh,
      powerFees,
    });
    setSaving(false);
    setMessage(result.error ? { ok: false, text: result.error } : { ok: true, text: result.message ?? "Įrašyta." });
  }

  return (
    <div className="eso-bill">
      <div>
        <strong>
          Išklotinė už {period(bill)}: {eur(bill.netMilli)} be PVM, {eur(bill.totalMilli)} su PVM
        </strong>
        <span className="muted">
          {" "}
          · galios dedamoji be PVM {eur(bill.powerFeeNetMilli)}
          {bill.powerKw !== null ? ` (${fmt(bill.powerKw)} kW·mėn.)` : ""}
          {bill.commonPowerFeeNetMilli !== null ? `, iš jos laiptinių ir parkingo ${eur(bill.commonPowerFeeNetMilli)}` : ""} · {fmt(bill.apartmentsKwh + bill.commonKwh)} kWh
          (butai {fmt(bill.apartmentsKwh)}, bendros {fmt(bill.commonKwh)})
        </span>
        {!s && <div className="muted small-note">ESO sąskaitos už šį mėnesį dar nėra (Tiekėjai) — įrašius bus paimtos išklotinės sumos.</div>}
        {s && s.provisional && (
          <div className="muted small-note">Dabar įrašyta iš lapo / išklotinės: {eur(s.totalMilli)} su PVM — bus pakeista išklotinės sumomis.</div>
        )}
        {s && !s.provisional && bill.differences.length === 0 && (
          <div className="eso-message ok">Sutampa su ESO sąskaita {s.number ?? ""}.</div>
        )}
        {bill.differences.length > 0 && !s?.provisional && (
          <div className="eso-warn">Nesutampa su ESO sąskaita {s?.number ?? ""}: {bill.differences.join("; ")}</div>
        )}
      </div>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <button type="button" className="btn" disabled={saving} onClick={save}>
          {saving ? "Saugoma…" : "Įrašyti kWh padalijimą"}
        </button>
        {message && <span className={`eso-message ${message.ok ? "ok" : "error"}`}>{message.text}</span>}
      </div>
    </div>
  );
}
