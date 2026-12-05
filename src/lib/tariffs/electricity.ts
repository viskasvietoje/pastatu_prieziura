/**
 * Electricity price per kWh, worked out the way the „Elektra“ sheet does:
 *
 *   for kWh   = paid to ESO − power fee (dedamoji, billed to apartments apart) + paid to the supplier
 *   price     = for kWh / all kWh (apartments + stairwells, parking, construction) / 1.21
 *
 * rounded to 3 decimals (0.1655 → 0.166). Amounts include VAT, the price does not.
 */
export type ElectricityInputs = {
  esoMilli: number | null;
  powerFeeMilli: number | null;
  supplierMilli: number | null;
  apartmentsKwh: number | null;
  commonKwh: number | null;
};

export const VAT = 1.21;

export function electricityForKwhMilli(e: ElectricityInputs): number {
  const eso = e.esoMilli ? e.esoMilli - (e.powerFeeMilli ?? 0) : 0;
  return eso + (e.supplierMilli ?? 0);
}

export function electricityTotalKwh(e: ElectricityInputs): number {
  return (e.apartmentsKwh ?? 0) + (e.commonKwh ?? 0);
}

/** micro-euros per kWh without VAT, or null when the bills or kWh are missing. */
export function electricityPriceMicro(e: ElectricityInputs): number | null {
  const kwh = electricityTotalKwh(e);
  if ((!e.esoMilli && !e.supplierMilli) || kwh <= 0) return null;
  const eur = electricityForKwhMilli(e) / 1000 / kwh / VAT;
  return Math.round(Number((eur * 1000).toPrecision(12))) * 1000;
}
