"use client";

import { useEffect, useState } from "react";
import {
  applyEsoAction,
  assignEsoObjectAction,
  openEsoScanAction,
  stopTrackingElectricityAction,
  saveEsoBillAction,
  type EsoScanInfo,
  type EsoBill,
  type EsoCheck,
  type EsoPreview,
  type EsoRow,
} from "@/lib/actions/eso-actions";
import { MONTHS_LT } from "@/lib/readings";
import { CloseIcon } from "@/components/icons";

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

/** The scan of an ESO statement in a dialog: which units' meters were read, and approving them. */
export function EsoScanDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const [data, setData] = useState<(EsoPreview & { scan?: EsoScanInfo }) | null>(null);
  // Bumped after an object is assigned: the scan is worked out again.
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    openEsoScanAction(id).then(
      (r) => live && setData(r),
      () => live && setData({ error: "Nepavyko atidaryti nuskaitymo." })
    );
    return () => {
      live = false;
    };
  }, [id, version]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal eso-modal" role="dialog" aria-modal="true" aria-label="ESO nuskaitymas" onClick={(e) => e.stopPropagation()}>
        {!data ? (
          <div className="eso-loading muted">Skaitoma…</div>
        ) : (
          <StatementCard
            key={version}
            reloaded={version > 0}
            onReload={() => setVersion((v) => v + 1)}
            buildingId={data.scan?.buildingId ?? ""}
            statement={{ ...data, fileName: data.fileName ?? data.scan?.fileName ?? "ESO išklotinė", id: 0 }}
            scan={data.scan}
            onClose={onClose}
          />
        )}
      </div>
    </div>
  );
}

function StatementCard({
  buildingId,
  statement,
  scan,
  onClose,
  onReload,
  reloaded = false,
}: {
  buildingId: string;
  statement: Statement;
  scan?: EsoScanInfo;
  onClose: () => void;
  onReload?: () => void;
  reloaded?: boolean;
}) {
  const [rows, setRows] = useState<EsoRow[]>(statement.rows ?? []);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [showUnmatched, setShowUnmatched] = useState(reloaded);
  const [assignTo, setAssignTo] = useState<Record<string, string>>({});
  const [assigning, setAssigning] = useState<string | null>(null);
  const candidates = statement.candidates ?? [];

  async function stopTracking(unitId: string, label: string) {
    if (!confirm(`${label}: elektros nebesekti? Rodmenų iš ESO šiam butui nebereikės (pvz., savininkas sutartį su ESO sudarė pats). Vėl įjungti galima buto kortelėje („Elektra sekama“).`)) return;
    setAssigning(unitId);
    const r = await stopTrackingElectricityAction(buildingId, unitId);
    setAssigning(null);
    if (r.error) setMessage({ ok: false, text: r.error });
    else onReload?.();
  }

  async function assign(objectNr: string) {
    const target = assignTo[objectNr];
    if (!target) return;
    setAssigning(objectNr);
    const meter = statement.unmatched?.find((u) => u.objectNr === objectNr)?.meterNumber ?? null;
    const r = await assignEsoObjectAction(buildingId, objectNr, target, meter);
    setAssigning(null);
    if (r.error) setMessage({ ok: false, text: r.error });
    else onReload?.();
  }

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
      items.map(({ unitId, year, month, from, to, difference, night }) => ({ unitId, year, month, from, to, difference, ...(night ? { night } : {}) }))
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
            {scan && ` · įkėlė ${scan.uploadedByName} ${new Date(scan.createdAt).toLocaleString("lt-LT")}`}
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
          {scan?.hasPdf && (
            <a className="btn small" href={`/app/eso-statements/${scan.id}/pdf`} target="_blank" rel="noreferrer">
              Atidaryti PDF
            </a>
          )}
          <button type="button" className="link-btn" onClick={onClose} aria-label="Uždaryti">
            <CloseIcon />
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
                  <td className="num">
                    {fmt(r.from)}
                    {r.night && <div className="muted small-note">N {fmt(r.night.from)}</div>}
                  </td>
                  <td className="num">
                    <strong>{fmt(r.to)}</strong>
                    {r.night && <div className="small-note">N {fmt(r.night.to)}</div>}
                  </td>
                  <td className="num">
                    {fmt(r.difference)}
                    {r.night && <div className="muted small-note">N {fmt(r.night.difference)}</div>}
                  </td>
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
            {showUnmatched ? "▾" : "▸"} Nepriskirti objektai ir be rodmenų ({statement.unmatched.length}) — laiptinės,
            įvadai, butai, kurių nėra šiame objekte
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
                  {u.knownAs && (
                    <span className="eso-known">
                      {" "}
                      → atpažinta: <strong>{u.knownAs}</strong>, bet išklotinėje nėra šio objekto rodmenų
                    </span>
                  )}
                  {u.knownUnitId && onReload && (
                    <span className="eso-assign">
                      <button
                        type="button"
                        className="btn small"
                        disabled={assigning !== null}
                        title="Savininkas sutartį su ESO sudarė pats – rodmenų nebebus"
                        onClick={() => void stopTracking(u.knownUnitId!, u.knownAs!)}
                      >
                        {assigning === u.knownUnitId ? "Saugoma…" : "Elektros nebesekti"}
                      </button>
                    </span>
                  )}
                  {onReload && candidates.length > 0 && !u.knownAs && (
                    <span className="eso-assign">
                      <select
                        aria-label={`Kam priskirti objektą ${u.objectNr}`}
                        value={assignTo[u.objectNr] ?? ""}
                        onChange={(e) => setAssignTo((prev) => ({ ...prev, [u.objectNr]: e.target.value }))}
                      >
                        <option value="">Priskirti…</option>
                        {candidates.some((c) => c.group === "unit") && (
                          <optgroup label="Butai / patalpos">
                            {candidates
                              .filter((c) => c.group === "unit")
                              .map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.label}
                                </option>
                              ))}
                          </optgroup>
                        )}
                        {candidates.some((c) => c.group === "meter") && (
                          <optgroup label="Bendri skaitliukai">
                            {candidates
                              .filter((c) => c.group === "meter")
                              .map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.label}
                                </option>
                              ))}
                          </optgroup>
                        )}
                      </select>
                      <button
                        type="button"
                        className="btn small"
                        disabled={!assignTo[u.objectNr] || assigning !== null}
                        onClick={() => void assign(u.objectNr)}
                      >
                        {assigning === u.objectNr ? "Saugoma…" : "Priskirti"}
                      </button>
                    </span>
                  )}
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
