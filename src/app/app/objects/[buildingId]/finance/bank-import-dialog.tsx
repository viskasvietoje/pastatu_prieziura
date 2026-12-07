"use client";

import { useEffect, useId, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  importBankPaymentsAction,
  previewBankStatementAction,
  type BankPreview,
  type BankRow,
  type BankRowStatus,
} from "@/lib/actions/bank-actions";
import Link from "next/link";
import { CloseIcon } from "@/components/icons";

const moneyFmt = new Intl.NumberFormat("lt-LT", { style: "currency", currency: "EUR" });
const money = (milli: number) => moneyFmt.format(milli / 1000);

const STATUS: Record<BankRowStatus, { label: string; cls: string }> = {
  new: { label: "Naujas", cls: "paid" },
  possible: { label: "Galimai jau yra", cls: "waiting" },
  duplicate: { label: "Jau įkeltas", cls: "muted" },
  ignored: { label: "Ne mūsų", cls: "muted" },
};

type Loaded = Required<Pick<BankPreview, "rows" | "units" | "skipped">> & {
  account: string | null;
  file: BankPreview["file"];
  already: BankPreview["already"];
  rentEnabled: boolean;
};

/**
 * Bank statement upload: read the PDF, show each received payment with the
 * unit it was recognised as, let the user fix or untick, then record.
 */
export function BankImportDialog({
  buildingId,
  companyId,
  companyName,
  onClose,
}: {
  buildingId: string;
  companyId: string;
  companyName: string;
  onClose: () => void;
}) {
  const id = useId();
  const router = useRouter();
  const [data, setData] = useState<Loaded | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [unitOf, setUnitOf] = useState<Record<string, string>>({});
  /** Lines paid for rent (the rest — utilities). */
  const [rentKeys, setRentKeys] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  function read(file: File) {
    setError(null);
    setDone(null);
    setSavedId(null);
    const fd = new FormData();
    fd.set("buildingId", buildingId);
    fd.set("companyId", companyId);
    fd.set("file", file);
    startTransition(async () => {
      const r = await previewBankStatementAction(fd);
      if (r.error || !r.rows || !r.units) {
        setError(r.error ?? "Nepavyko perskaityti išrašo.");
        setData(null);
        return;
      }
      setData({
        rows: r.rows,
        units: r.units,
        skipped: r.skipped ?? 0,
        account: r.account ?? null,
        file: r.file,
        already: r.already ?? null,
        rentEnabled: !!r.rentEnabled,
      });
      setChosen(new Set(r.rows.filter((x) => x.status === "new").map((x) => x.key)));
      setUnitOf(Object.fromEntries(r.rows.map((x) => [x.key, x.unitId ?? ""])));
      const rentOf = new Map(r.units.map((u) => [u.id, u.rentMilli]));
      setRentKeys(new Set(r.rentEnabled ? r.rows.filter((x) => x.unitId && rentOf.get(x.unitId) === x.amountMilli).map((x) => x.key) : []));
    });
  }

  const byBuilding = useMemo(() => {
    const groups = new Map<string, { name: string; units: Loaded["units"] }>();
    for (const u of data?.units ?? []) {
      const g = groups.get(u.buildingId) ?? { name: u.buildingName, units: [] };
      g.units.push(u);
      groups.set(u.buildingId, g);
    }
    return [...groups.values()];
  }, [data]);

  const rows = data?.rows ?? [];
  const selected = rows.filter((r) => chosen.has(r.key));
  const selectedMilli = selected.reduce((s, r) => s + r.amountMilli, 0);
  const counts = {
    recognised: rows.filter((r) => r.status === "new" && unitOf[r.key]).length,
    unknown: rows.filter((r) => r.status === "new" && !unitOf[r.key]).length,
    possible: rows.filter((r) => r.status === "possible").length,
    old: rows.filter((r) => r.status === "duplicate" || r.status === "ignored").length,
  };
  const dates = rows.map((r) => r.date);

  function toggle(r: BankRow) {
    setChosen((s) => {
      const n = new Set(s);
      if (n.has(r.key)) n.delete(r.key);
      else n.add(r.key);
      return n;
    });
  }

  /** `archiveOnly`: keep the statement (PDF and what was read) without recording any payment — for old statements already entered. */
  function save(archiveOnly = false) {
    if (!data) return;
    const recordRows = archiveOnly ? [] : selected;
    startTransition(async () => {
      const res = await importBankPaymentsAction({
        buildingId,
        companyId,
        account: data.account,
        rows: recordRows.map((r) => {
          const unitId = unitOf[r.key] || null;
          const changed = unitId !== r.unitId;
          return {
            key: r.key,
            date: r.date,
            payer: r.payer,
            amountMilli: r.amountMilli,
            unitId,
            occupantId: changed ? null : r.occupantId,
            learn: !!unitId && (changed || r.how === "name"),
            kind: rentKeys.has(r.key) ? ("RENT" as const) : ("UTILITIES" as const),
          };
        }),
        statement: data.file
          ? {
              hash: data.file.hash,
              stored: data.file.stored,
              fileName: data.file.name,
              size: data.file.size,
              skipped: data.skipped,
              rows: data.rows.map((r) => ({
                key: r.key,
                date: r.date,
                payer: r.payer,
                amountMilli: r.amountMilli,
                status: r.status,
                reason: r.reason,
                chosen: !archiveOnly && chosen.has(r.key),
                unitId: unitOf[r.key] || null,
              })),
            }
          : undefined,
      });
      if (res.error) {
        setError(res.error);
        return;
      }
      router.refresh();
      setSavedId(res.statementId ?? null);
      const unknown = (res.inserted ?? 0) - (res.assigned ?? 0);
      if (recordRows.length === 0) {
        setDone("Išrašas išsaugotas archyve. Mokėjimai neįrašyti.");
        setData(null);
        return;
      }
      setDone(
        `Įrašyta mokėjimų: ${res.inserted}, priskirta butams: ${res.assigned}.` +
          (unknown > 0 ? ` Nepriskirti (${unknown}) laukia sąraše „Nepriskirti mokėjimai“.` : "") +
          (res.rematched ? ` Anksčiau nepriskirtų dabar atpažinta: ${res.rematched}.` : "")
      );
      setData(null);
    });
  }

  return (
    <div className="modal-backdrop payment-backdrop" onClick={onClose}>
      <div
        className="modal bank-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <h3 id={`${id}-title`}>Banko išrašas</h3>
            <div className="muted">
              {companyName}
              {data?.account ? ` · sąskaita ${data.account}` : ""}
              {dates.length ? ` · ${dates[0]} – ${dates[dates.length - 1]}` : ""}
            </div>
          </div>
          <button type="button" className="link-btn" onClick={onClose} aria-label="Uždaryti">
            <CloseIcon />
          </button>
        </div>

        {error && <div className="auth-error">{error}</div>}
        {done && (
          <div className="notice-ok">
            ✓ {done}
            {savedId && (
              <>
                {" "}
                <Link href={`/app/objects/${buildingId}/bank/${savedId}`} onClick={onClose}>
                  Atidaryti išrašą →
                </Link>
              </>
            )}
          </div>
        )}
        {data?.already && (
          <div className="billing-banner warn">
            Šis failas jau įkeltas {new Date(data.already.createdAt).toLocaleString("lt-LT")} ({data.already.by}) —{" "}
            <Link href={`/app/objects/${buildingId}/bank/${data.already.id}`} onClick={onClose}>
              atidaryti
            </Link>
            . Jau įrašytos eilutės pažymėtos „Jau įkeltas“.
          </div>
        )}

        {!data && (
          <label className={`bank-drop ${pending ? "busy" : ""}`}>
            <input
              type="file"
              accept="application/pdf,.pdf"
              disabled={pending}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) read(f);
                e.target.value = "";
              }}
            />
            <strong>{pending ? "Skaitomas išrašas…" : done ? "Įkelti kitą išrašą (PDF)" : "Pasirinkite banko išrašą (PDF)"}</strong>
            <span className="muted">
              Gauti mokėjimai priskiriami butams pagal mokėtojo vardą. Prieš įrašant galėsite patikrinti ir pataisyti.
            </span>
          </label>
        )}

        {data && (
          <>
            <div className="bank-summary">
              <span>
                <strong>{counts.recognised}</strong> atpažinti
              </span>
              <span>
                <strong>{counts.unknown}</strong> neatpažinti
              </span>
              {counts.possible > 0 && (
                <span>
                  <strong>{counts.possible}</strong> galimai jau yra
                </span>
              )}
              {counts.old > 0 && (
                <span>
                  <strong>{counts.old}</strong> jau įkelti
                </span>
              )}
              {data.skipped > 0 && <span className="muted">{data.skipped} išlaidų / neperskaitytų eilučių praleista</span>}
            </div>
            <div className="ledger-scroll bank-scroll">
              <table className="ledger-table bank-table">
                <thead>
                  <tr>
                    <th aria-label="Įrašyti">
                      <input
                        type="checkbox"
                        aria-label="Pažymėti visus naujus"
                        checked={selected.length > 0 && selected.length === rows.filter((r) => r.status === "new" || r.status === "possible").length}
                        onChange={(e) =>
                          setChosen(
                            new Set(
                              e.target.checked
                                ? rows.filter((r) => r.status === "new" || r.status === "possible").map((r) => r.key)
                                : []
                            )
                          )
                        }
                      />
                    </th>
                    <th>Data</th>
                    <th>Mokėtojas</th>
                    <th className="num">Suma</th>
                    <th>Butas</th>
                    <th>Būsena</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const locked = r.status === "duplicate" || r.status === "ignored";
                    return (
                      <tr key={r.key} className={locked ? "bank-old" : chosen.has(r.key) ? "" : "bank-off"}>
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`Įrašyti ${r.date} ${r.payer}`}
                            checked={chosen.has(r.key)}
                            disabled={locked}
                            onChange={() => toggle(r)}
                          />
                        </td>
                        <td>{r.date}</td>
                        <td className="bank-payer">{r.payer || <span className="muted">—</span>}</td>
                        <td className="num">{money(r.amountMilli)}</td>
                        <td>
                          <select
                            aria-label="Butas"
                            disabled={locked}
                            value={unitOf[r.key] ?? ""}
                            className={unitOf[r.key] ? "" : "bank-unknown"}
                            onChange={(e) => {
                              const v = e.target.value;
                              setUnitOf((m) => ({ ...m, [r.key]: v }));
                            }}
                          >
                            <option value="">— nepriskirtas —</option>
                            {byBuilding.length > 1
                              ? byBuilding.map((g) => (
                                  <optgroup key={g.name} label={g.name}>
                                    {g.units.map((u) => (
                                      <option key={u.id} value={u.id}>
                                        {u.label}
                                      </option>
                                    ))}
                                  </optgroup>
                                ))
                              : byBuilding[0]?.units.map((u) => (
                                  <option key={u.id} value={u.id}>
                                    {u.label}
                                  </option>
                                ))}
                          </select>
                          {data?.rentEnabled && (
                            <label className="bank-rent" title="Pažymėkite, jei sumokėta už nuomą (ne komunalines)">
                              <input
                                type="checkbox"
                                disabled={locked}
                                checked={rentKeys.has(r.key)}
                                onChange={(e) => {
                                  const on = e.target.checked;
                                  setRentKeys((k) => {
                                    const n = new Set(k);
                                    if (on) n.add(r.key);
                                    else n.delete(r.key);
                                    return n;
                                  });
                                }}
                              />
                              už nuomą
                            </label>
                          )}
                          {r.how && unitOf[r.key] === r.unitId && (
                            <div className="muted small-note">{r.how === "alias" ? "žinomas mokėtojas" : "pagal savininko / nuomininko vardą"}</div>
                          )}
                        </td>
                        <td>
                          <span className={`pill fin-pill ${STATUS[r.status].cls}`} title={r.reason ?? undefined}>
                            {STATUS[r.status].label}
                          </span>
                          {r.reason && r.status === "possible" && <div className="muted small-note">{r.reason}</div>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}

        <div className="uf-actions">
          {data && (
            <button type="button" className="btn" onClick={() => setData(null)} disabled={pending}>
              Kitas failas
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            {done ? "Uždaryti" : "Atšaukti"}
          </button>
          {data && data.file && !data.already && selected.length > 0 && (
            <button
              type="button"
              className="btn"
              onClick={() => save(true)}
              disabled={pending}
              title="Senas išrašas, kurio mokėjimai jau įrašyti: išsaugomas tik failas ir nuskaitymas"
            >
              Išsaugoti be įrašymo
            </button>
          )}
          {data && (
            <button
              type="button"
              className="btn primary"
              onClick={() => save()}
              disabled={pending || (selected.length === 0 && (!data.file || !!data.already))}
            >
              {pending
                ? "Saugoma…"
                : selected.length === 0
                  ? "Išsaugoti išrašą"
                  : `Įrašyti ${selected.length} mokėj. (${money(selectedMilli)})`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
