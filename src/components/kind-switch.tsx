"use client";

export type InvoiceKindValue = "UTILITIES" | "RENT";

/** Komunalinės ↔ Nuoma. */
export function KindSwitch({ kind, onChange }: { kind: InvoiceKindValue; onChange: (k: InvoiceKindValue) => void }) {
  const rent = kind === "RENT";
  return (
    <div className="kind-switch">
      <button type="button" className={rent ? "" : "on"} onClick={() => onChange("UTILITIES")}>
        Komunalinės
      </button>
      <button
        type="button"
        role="switch"
        aria-checked={rent}
        aria-label="Nuomos sąskaitos"
        className={`kind-switch-track ${rent ? "rent" : ""}`}
        onClick={() => onChange(rent ? "UTILITIES" : "RENT")}
      >
        <span />
      </button>
      <button type="button" className={rent ? "on" : ""} onClick={() => onChange("RENT")}>
        Nuoma
      </button>
    </div>
  );
}
