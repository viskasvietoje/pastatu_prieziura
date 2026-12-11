"use client";

import { useEffect, useState } from "react";
import { openSupplierLinesAction, type SupplierLinesView } from "@/lib/actions/supplier-invoice-actions";
import { assignEsoObjectAction } from "@/lib/actions/eso-actions";
import { CloseIcon } from "@/components/icons";

const numFmt = new Intl.NumberFormat("lt-LT", { maximumFractionDigits: 2 });
const eurFmt = new Intl.NumberFormat("lt-LT", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const eur = (milli: number) => eurFmt.format(milli / 1000);

/**
 * An Enefit invoice's objects (ESO object numbers): which unit or common meter
 * each one is. An unknown object can be assigned to a free unit — its card
 * gets the object number and, from the ESO statements, the meter number.
 */
export function SupplierLinesDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const [data, setData] = useState<SupplierLinesView | null>(null);
  const [version, setVersion] = useState(0);
  const [assignTo, setAssignTo] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    openSupplierLinesAction(id).then(
      (r) => live && setData(r),
      () => live && setData({ error: "Nepavyko atidaryti eilučių." })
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

  async function assign(objectNr: string) {
    const target = assignTo[objectNr];
    if (!target || !data?.buildingId) return;
    setBusy(objectNr);
    setError(null);
    const r = await assignEsoObjectAction(data.buildingId, objectNr, target);
    setBusy(null);
    if (r.error) setError(r.error);
    else setVersion((v) => v + 1);
  }

  const rows = data?.rows ?? [];
  const candidates = data?.candidates ?? [];
  const unknown = rows.filter((r) => !r.unit && !r.common).length;
  const sum = (k: "kwh" | "netMilli" | "totalMilli") => rows.reduce((a, r) => a + r[k], 0);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal eso-modal" role="dialog" aria-modal="true" aria-label="Sąskaitos eilutės" onClick={(e) => e.stopPropagation()}>
        {!data ? (
          <div className="eso-loading muted">Skaitoma…</div>
        ) : (
          <div className="panel eso-card">
            <div className="panel-title">
              <div>
                <h3>{data.title ?? "Sąskaitos eilutės"}</h3>
                {!data.error && (
                  <div className="muted">
                    Objektų: {rows.length}
                    {unknown ? ` · nepriskirta: ${unknown}` : " · visi atpažinti"}
                  </div>
                )}
              </div>
              <button type="button" className="link-btn" onClick={onClose} aria-label="Uždaryti">
                <CloseIcon />
              </button>
            </div>
            {data.error && <div className="eso-message error">{data.error}</div>}
            {error && <div className="eso-message error">{error}</div>}
            {rows.length > 0 && (
              <div className="scroll">
                <table className="eso-table">
                  <thead>
                    <tr>
                      <th>Objekto nr.</th>
                      <th>Adresas</th>
                      <th>Butas / skaitliukas</th>
                      <th className="num">kWh</th>
                      <th className="num">Be PVM, €</th>
                      <th className="num">Su PVM, €</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.objectNr}>
                        <td>{r.objectNr}</td>
                        <td>{r.address}</td>
                        <td>
                          {r.unit ? (
                            <>
                              <strong>{r.unit.label}</strong>
                              {r.unit.meter && <div className="muted small-note">{r.unit.meter}</div>}
                            </>
                          ) : r.common ? (
                            <strong>{r.common}</strong>
                          ) : candidates.length ? (
                            <span className="eso-assign">
                              <select
                                aria-label={`Kam priskirti objektą ${r.objectNr}`}
                                value={assignTo[r.objectNr] ?? ""}
                                onChange={(e) => setAssignTo((prev) => ({ ...prev, [r.objectNr]: e.target.value }))}
                              >
                                <option value="">Priskirti…</option>
                                {candidates.some((c) => c.group === "unit") && (
                                  <optgroup label="Laisvi butai / patalpos">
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
                                disabled={!assignTo[r.objectNr] || busy !== null}
                                onClick={() => void assign(r.objectNr)}
                              >
                                {busy === r.objectNr ? "Saugoma…" : "Priskirti"}
                              </button>
                            </span>
                          ) : (
                            <span className="muted">nepriskirta</span>
                          )}
                        </td>
                        <td className="num">{numFmt.format(r.kwh)}</td>
                        <td className="num">{eur(r.netMilli)}</td>
                        <td className="num">{eur(r.totalMilli)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={3}>
                        <strong>Iš viso</strong>
                      </td>
                      <td className="num">
                        <strong>{numFmt.format(sum("kwh"))}</strong>
                      </td>
                      <td className="num">
                        <strong>{eur(sum("netMilli"))}</strong>
                      </td>
                      <td className="num">
                        <strong>{eur(sum("totalMilli"))}</strong>
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
