"use client";

import { useId } from "react";

const OPTIONS = [
  { value: "VACANT", label: "Laisvas", className: "vacant" },
  { value: "RENTED", label: "Nuoma", className: "rented" },
  { value: "SOLD", label: "Parduotas", className: "sold" },
] as const;

export function StatusPicker({ defaultValue = "VACANT", onChange }: { defaultValue?: string; onChange?: (value: string) => void }) {
  const id = useId();

  return (
    <div className="status-picker">
      {OPTIONS.map((opt) => (
        <label className={`status-bubble ${opt.className}`} key={opt.value}>
          <input
            type="radio"
            name="occupancyStatus"
            value={opt.value}
            defaultChecked={defaultValue === opt.value}
            id={`${id}-${opt.value}`}
            onChange={() => onChange?.(opt.value)}
          />
          {opt.label}
        </label>
      ))}
    </div>
  );
}
