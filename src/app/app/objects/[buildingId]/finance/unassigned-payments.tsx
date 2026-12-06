"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { assignPaymentUnitAction, ignorePaymentAction } from "@/lib/actions/bank-actions";
import type { UnitFinance } from "@/lib/finance";

const moneyFmt = new Intl.NumberFormat("lt-LT", { style: "currency", currency: "EUR" });
const money = (milli: number) => moneyFmt.format(milli / 1000);
const naturalCompare = (a: string, b: string) => a.localeCompare(b, "lt", { numeric: true, sensitivity: "base" });
const unitLabel = (u: UnitFinance) => u.projectNumber ?? `Butas ${u.number}`;

export type OpenPayment = {
  id: string;
  date: string;
  amountMilli: number;
  payer: string | null;
  purpose: string | null;
  ignored: boolean;
  monthOnly: boolean;
};

/** Payments the bank import could not tie to a unit: assign one (the payer is remembered) or mark "ne mūsų". */
export function UnassignedPayments({
  payments,
  units,
  canManageFinance,
}: {
  payments: OpenPayment[];
  units: UnitFinance[];
  canManageFinance: boolean;
}) {
  const router = useRouter();
  const [showIgnored, setShowIgnored] = useState(false);
  const [unitOf, setUnitOf] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [pending, startTransition] = useTransition();

  const open = payments.filter((p) => !p.ignored);
  const ignored = payments.filter((p) => p.ignored);
  const list = showIgnored ? ignored : open;
  const sorted = [...units].sort((a, b) => naturalCompare(unitLabel(a), unitLabel(b)));
  if (open.length === 0 && ignored.length === 0) return null;

  function assign(p: OpenPayment) {
    const unitId = unitOf[p.id];
    if (!unitId) return;
    startTransition(async () => {
      const r = await assignPaymentUnitAction(p.id, unitId);
      if (r.error) {
        setNotice({ text: r.error, error: true });
        return;
      }
      const u = units.find((x) => x.id === unitId);
      setNotice({
        text: `✓ Priskirta ${u ? unitLabel(u) : ""}${p.payer ? `; „${p.payer}“ bus atpažįstamas automatiškai` : ""}${r.also ? ` (dar ${r.also} to paties mokėtojo)` : ""}`,
      });
      router.refresh();
    });
  }

  function ignore(p: OpenPayment, value: boolean) {
    startTransition(async () => {
      const r = await ignorePaymentAction(p.id, value);
      if (r.error) setNotice({ text: r.error, error: true });
      else {
        setNotice(null);
        router.refresh();
      }
    });
  }

  return (
    <div className="panel unassigned-panel" id="unassigned">
      <div className="panel-title">
        <h3>{showIgnored ? "Pažymėti „ne mūsų“" : "Nepriskirti mokėjimai"}</h3>
        {notice ? (
          <span className={`notice ${notice.error ? "error" : ""}`} role="status">
            {notice.text}
          </span>
        ) : (
          <span className="muted">
            {showIgnored
              ? "Neskaičiuojami į jokio buto likutį"
              : `${open.length} mokėj. · ${money(open.reduce((s, p) => s + p.amountMilli, 0))} — mokėtojas neatpažintas`}
          </span>
        )}
      </div>
      <div className="scroll">
        <table className="ledger-table unassigned-table">
          <thead>
            <tr>
              <th>Data</th>
              <th>Mokėtojas</th>
              <th className="num">Suma</th>
              {canManageFinance && <th>{showIgnored ? "" : "Butas"}</th>}
            </tr>
          </thead>
          <tbody>
            {list.length === 0 ? (
              <tr>
                <td colSpan={4} className="muted" style={{ padding: 16, textAlign: "center" }}>
                  Visi mokėjimai priskirti.
                </td>
              </tr>
            ) : (
              list.map((p) => (
                <tr key={p.id}>
                  <td>{p.monthOnly ? p.date.slice(0, 7) : p.date}</td>
                  <td>
                    {p.payer ?? <span className="muted">—</span>}
                    {p.purpose && <div className="muted small-note">{p.purpose}</div>}
                  </td>
                  <td className="num">{money(p.amountMilli)}</td>
                  {canManageFinance && (
                    <td>
                      {showIgnored ? (
                        <button type="button" className="btn small" disabled={pending} onClick={() => ignore(p, false)}>
                          Grąžinti
                        </button>
                      ) : (
                        <div className="unassigned-actions">
                          <select
                            aria-label="Butas"
                            value={unitOf[p.id] ?? ""}
                            onChange={(e) => {
                              const v = e.target.value;
                              setUnitOf((m) => ({ ...m, [p.id]: v }));
                            }}
                          >
                            <option value="">Pasirinkite butą…</option>
                            {sorted.map((u) => (
                              <option key={u.id} value={u.id}>
                                {unitLabel(u)}
                                {u.ownerName ? ` — ${u.ownerName}` : ""}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className="btn small primary"
                            disabled={pending || !unitOf[p.id]}
                            onClick={() => assign(p)}
                          >
                            Priskirti
                          </button>
                          <button
                            type="button"
                            className="btn small"
                            disabled={pending}
                            title="Mokėjimas nepriklauso nė vienam šio namo butui (kitas namas, grąžinimas…)"
                            onClick={() => ignore(p, true)}
                          >
                            Ne mūsų
                          </button>
                        </div>
                      )}
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {ignored.length > 0 && (
        <button type="button" className="link-btn unassigned-toggle" onClick={() => setShowIgnored((v) => !v)}>
          {showIgnored ? "← Nepriskirti mokėjimai" : `Pažymėti „ne mūsų“ (${ignored.length})`}
        </button>
      )}
    </div>
  );
}
