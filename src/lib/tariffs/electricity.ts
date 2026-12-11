/**
 * Electricity price per kWh, worked out the way the „Elektra“ sheet does,
 * from the amounts without VAT:
 *
 *   for kWh = ESO invoice − power fee (dedamoji, billed to apartments apart) + supplier (Enefit) invoice
 *   price   = for kWh / all kWh on the ESO invoice (apartments, stairwells, parking, construction)
 *
 * rounded to 3 decimals (0.1655 → 0.166).
 *
 * Fontanų Namai (another buyer's invoices count too — UAB Osas' Enefit with
 * UAB E47's ESO): price = every invoice's amount ÷ the kWh (ESO and Enefit
 * bill the same energy: the ESO invoices' kWh, else Enefit's).
 */
export type ElectricityInputs = {
  esoNetMilli: number | null;
  powerFeeNetMilli: number | null;
  supplierNetMilli: number | null;
  kwh: number | null;
  /** Fontanų Namai: the invoices summed as they are (no power fee taken off); kWh once (ESO's, else Enefit's). */
  sumAll?: boolean;
  esoKwh?: number | null;
  supplierKwh?: number | null;
};

export const VAT = 1.21;

export function electricityForKwhMilli(e: ElectricityInputs): number {
  return (e.esoNetMilli ?? 0) - (e.sumAll ? 0 : (e.powerFeeNetMilli ?? 0)) + (e.supplierNetMilli ?? 0);
}

/** micro-euros per kWh without VAT, or null while a bill or the kWh are missing. */
export function electricityPriceMicro(e: ElectricityInputs): number | null {
  if (e.esoNetMilli === null || e.supplierNetMilli === null || !e.kwh || e.kwh <= 0) return null;
  const eur = electricityForKwhMilli(e) / 1000 / e.kwh;
  return Math.round(Number((eur * 1000).toPrecision(12))) * 1000;
}

const eurStr = (milli: number | null) =>
  ((milli ?? 0) / 1000).toLocaleString("lt-LT", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "(1 716,77 − 1 451,80 + 571,91) € ÷ 5 284 kWh = 0,158 €/kWh" */
export function electricityExplain(e: ElectricityInputs): string {
  const price = electricityPriceMicro(e);
  const priceStr = price === null ? "—" : (price / 1e6).toLocaleString("lt-LT", { minimumFractionDigits: 3 });
  if (e.sumAll)
    return (
      `(ESO ${eurStr(e.esoNetMilli)} + Enefit ${eurStr(e.supplierNetMilli)}) € be PVM = ${eurStr(electricityForKwhMilli(e))} € ÷ ` +
      `${(e.kwh ?? 0).toLocaleString("lt-LT")} kWh (${e.esoKwh !== null && e.esoKwh !== undefined ? "ESO" : "Enefit"}` +
      `${e.esoKwh != null && e.supplierKwh != null && e.esoKwh !== e.supplierKwh ? `; Enefit ${e.supplierKwh.toLocaleString("lt-LT")} kWh` : ""}) = ${priceStr} €/kWh`
    );
  return (
    `(ESO ${eurStr(e.esoNetMilli)} − dedamoji ${eurStr(e.powerFeeNetMilli)} + Enefit ${eurStr(e.supplierNetMilli)}) € be PVM = ` +
    `${eurStr(electricityForKwhMilli(e))} € ÷ ${(e.kwh ?? 0).toLocaleString("lt-LT")} kWh = ` +
    `${price === null ? "—" : (price / 1e6).toLocaleString("lt-LT", { minimumFractionDigits: 3 })} €/kWh`
  );
}
