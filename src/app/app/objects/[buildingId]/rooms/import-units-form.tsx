"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { importUnitsFromCsvAction, type ImportUnitsResult } from "@/lib/actions/unit-import-action";
import { CloseIcon } from "@/components/icons";

export function ImportUnitsForm({ buildingId }: { buildingId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<ImportUnitsResult | null>(null);
  const [isPending, startTransition] = useTransition();

  function close() {
    setOpen(false);
    setFile(null);
    setResult(null);
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    const formData = new FormData();
    formData.set("csv", file);
    startTransition(async () => {
      const r = await importUnitsFromCsvAction(buildingId, formData);
      setResult(r);
      if (r.success) router.refresh();
    });
  }

  return (
    <>
      <button className="btn" type="button" onClick={() => setOpen(true)}>
        Importuoti iš CSV
      </button>

      {open && (
        <div className="drawer-backdrop" onClick={close}>
          <div className="drawer" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-head">
              <h3>Importuoti patalpas iš CSV</h3>
              <button type="button" className="link-btn" onClick={close} aria-label="Uždaryti">
                <CloseIcon />
              </button>
            </div>

            <p className="muted" style={{ marginBottom: 16 }}>
              Failas turi turėti stulpelius: <code>Buto nr</code>, <code>Kvadratūra, m2</code>, ir
              neprivalomai <code>Buto projektinis nr</code> (pagal jį nustatomas aukštas),{" "}
              <code>Registro nr.</code>, <code>Unikalus nr.</code>, <code>Skaitliuko nr.</code> (arba <code>Objekto nr.</code>).
              Patalpa su tuo pačiu numeriu bus atnaujinta, o ne sudubliuota.
            </p>

            {result?.error && <div className="auth-error">{result.error}</div>}

            {result?.success && (
              <div className="auth-field" style={{ background: "#e8f6ee", borderRadius: 8, padding: 12 }}>
                <strong style={{ color: "#267b50" }}>Importas baigtas</strong>
                <div className="muted">
                  Sukurta: {result.created} · Atnaujinta: {result.updated} · Praleista: {result.skipped}
                </div>
                {result.skippedRows && result.skippedRows.length > 0 && (
                  <ul className="muted" style={{ margin: "8px 0 0", paddingLeft: 18 }}>
                    {result.skippedRows.slice(0, 10).map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <form onSubmit={handleSubmit} style={{ marginTop: 16 }}>
              <div className="auth-field">
                <label htmlFor="csv">CSV failas</label>
                <input
                  id="csv"
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                  required
                />
              </div>
              <button type="submit" className="btn primary" style={{ width: "100%" }} disabled={isPending || !file}>
                {isPending ? "Importuojama…" : "Importuoti"}
              </button>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
