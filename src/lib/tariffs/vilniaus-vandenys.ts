/**
 * Vilniaus vandenys prices change rarely, so they are kept here rather than
 * fetched. Each entry applies from its month until the next one; add a new
 * entry (sorted by month) when a price changes.
 */
const PRICES: Array<{ from: string; coldWaterEur: number; meterFeeEur: number | null }> = [
  { from: "2025-01", coldWaterEur: 1.87, meterFeeEur: null },
  { from: "2026-01", coldWaterEur: 1.87, meterFeeEur: 0.89 },
  { from: "2026-02", coldWaterEur: 2.05, meterFeeEur: 0.89 },
];

/** Cold water €/m³ and meter fee €/month for "YYYY-MM", in micro-euros; null when unknown. */
export function vilniausVandenys(year: number, month: number) {
  const ym = `${year}-${String(month).padStart(2, "0")}`;
  const p = PRICES.filter((x) => x.from <= ym).at(-1);
  if (!p) return null;
  return {
    coldWaterMicro: Math.round(p.coldWaterEur * 1_000_000),
    meterFeeMicro: p.meterFeeEur === null ? null : Math.round(p.meterFeeEur * 1_000_000),
  };
}
