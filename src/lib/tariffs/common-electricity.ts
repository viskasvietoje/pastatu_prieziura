/**
 * Common electricity (stairwells, parking, construction inlet) per m².
 *
 * From 2026-11 on:
 *   ((A + B + C stairwells + parking meters' kWh) × the SAME month's price without VAT
 *     + the stairwells' and parking's power charge) ÷ building area
 * Only the common meters: the developer's apartments and the construction inlet
 * are not the residents' to pay. The power charge is taken out of the electricity
 * price, so the common meters' share of it is carried here.
 *
 * Until 2026-10 (billed from the „Elektra“ sheet's row 26, never recalculated):
 *   (all kWh − apartments' kWh) × the PREVIOUS month's price ÷ area, no power charge.
 *
 * Kept in micro-euros per m², rounded to 4 decimals like the other tariffs.
 */
/** micro-euros → rounded to 4 decimals of a euro (0,083602 → 0,0836). */
export const round4 = (micro: number) => Math.round(micro / 100) * 100;

export const COMMON_ELECTRICITY_NEW_FROM = 2026 * 12 + 11 - 1; // MonthKey of 2026-11

/** Which month's price the month (year × 12 + month − 1) uses, and whether the power charge counts. */
export function commonElectricityMethod(key: number): { priceKey: number; withPowerFee: boolean } {
  return key >= COMMON_ELECTRICITY_NEW_FROM ? { priceKey: key, withPowerFee: true } : { priceKey: key - 1, withPowerFee: false };
}

export type CommonElectricityInputs = {
  /** From 2026-11 the common meters' kWh (stairwells A, B, C, parking); before, all kWh minus the apartments'. */
  commonKwh: number | null;
  /** Electricity price without VAT of the month the method takes (see commonElectricityMethod), micro-euros per kWh. */
  priceMicro: number | null;
  /** Which month that price is from, e.g. "2026-09". */
  priceMonth: string;
  /** Whether the power charge counts (from 2026-11). */
  withPowerFee: boolean;
  /** Galios dedamoji of the stairwells and parking, without VAT (null: not known). */
  powerFeeNetMilli: number | null;
  /** Building area, m² (Building.totalArea). */
  area: number | null;
};

export function commonElectricityMicro(e: CommonElectricityInputs): number | null {
  if (e.commonKwh === null || e.priceMicro === null || !e.area || e.area <= 0) return null;
  // €: kWh × µ€/kWh / 1e6 + m€ / 1e3; → µ€/m².
  const fee = e.withPowerFee ? (e.powerFeeNetMilli ?? 0) : 0;
  return round4((e.commonKwh * e.priceMicro + fee * 1000) / e.area);
}

const n = (v: number, digits = 0) => v.toLocaleString("lt-LT", { minimumFractionDigits: digits, maximumFractionDigits: Math.max(digits, 2) });

/** "(2 299 kWh × 0,158 €/kWh (2026-09) + dedamoji 170,80 €) ÷ 4 320 m² = 0,1236 €/m²" */
export function commonElectricityExplain(e: CommonElectricityInputs): string {
  const v = commonElectricityMicro(e);
  const kwh = `${e.commonKwh === null ? (e.withPowerFee ? "laiptinių ir parkingo skaitliukų kWh nėra" : "—") : n(e.commonKwh)}${e.commonKwh === null && e.withPowerFee ? "" : " kWh"} × ${e.priceMicro === null ? "—" : n(e.priceMicro / 1e6, 3)} €/kWh (${e.priceMonth})`;
  const fee = e.powerFeeNetMilli === null ? "galios dedamoji dar nežinoma" : `dedamoji ${n(e.powerFeeNetMilli / 1000, 2)} €`;
  return (
    (e.withPowerFee ? `(${kwh} + ${fee}) ÷ ` : `${kwh} ÷ `) +
    `${e.area ? n(e.area) : "—"} m² = ${v === null ? "—" : n(v / 1e6, 4)} €/m²`
  );
}
