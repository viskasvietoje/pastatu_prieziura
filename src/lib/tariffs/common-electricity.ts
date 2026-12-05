/**
 * Common electricity (stairwells, parking, construction inlet) per m², as the
 * „Elektra“ sheet's row 26 „Bendra elektra be PVM“ works it out:
 *
 *   (all kWh on the ESO invoice − apartments' kWh) × the PREVIOUS month's price without VAT ÷ building area
 *
 * kept in micro-euros per m² (6 decimals, unrounded like the sheet).
 */
export type CommonElectricityInputs = {
  /** All kWh minus the apartments' kWh (stairwells A, B, C, parking, construction). */
  commonKwh: number | null;
  /** Electricity price without VAT of the month before, micro-euros per kWh. */
  priceMicro: number | null;
  /** Which month that price is from, e.g. "2026-09". */
  priceMonth: string;
  /** Building area, m² (Building.totalArea). */
  area: number | null;
};

export function commonElectricityMicro(e: CommonElectricityInputs): number | null {
  if (e.commonKwh === null || e.priceMicro === null || !e.area || e.area <= 0) return null;
  return Math.round((e.commonKwh * e.priceMicro) / e.area);
}

const n = (v: number, digits = 0) => v.toLocaleString("lt-LT", { minimumFractionDigits: digits, maximumFractionDigits: Math.max(digits, 2) });

/** "2 299 kWh × 0,158 €/kWh (2026-09) ÷ 4 320 m² = 0,0841 €/m²" */
export function commonElectricityExplain(e: CommonElectricityInputs): string {
  const v = commonElectricityMicro(e);
  return (
    `${e.commonKwh === null ? "—" : n(e.commonKwh)} kWh × ${e.priceMicro === null ? "—" : n(e.priceMicro / 1e6, 3)} €/kWh (${e.priceMonth}) ÷ ` +
    `${e.area ? n(e.area) : "—"} m² = ${v === null ? "—" : n(v / 1e6, 4)} €/m²`
  );
}
