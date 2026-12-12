/**
 * The heating price of a building whose flats' heat comes from the Miesto gijos
 * invoice (UAB E47: Fontanų Namai, and Burbiškės from the same invoices):
 *
 *   the month's Miesto gijos invoices' heat lines (kWh) without VAT ÷ their kWh
 *
 * A credit invoice („KREDITINĖ“, negative) is summed in. Hot water m³ and the
 * meter fee are not heat. Rounded to 4 decimals, micro-euros per kWh.
 */
export type HeatingInputs = {
  /** Σ the heat lines' sums without VAT, m€ (null: an invoice without them — entered by hand). */
  heatNetMilli: number | null;
  /** Σ kWh. */
  kwh: number | null;
  invoices: number;
  credits: number;
  /** The invoices are kept in another building (Burbiškės: Fontanų Namai's). */
  sourceName: string | null;
};

export function heatingPriceMicro(e: HeatingInputs): number | null {
  if (e.heatNetMilli === null || e.kwh === null || e.kwh <= 0) return null;
  const v = Math.round((e.heatNetMilli * 1000) / e.kwh / 100) * 100;
  return v > 0 ? v : null;
}

const n = (v: number, digits = 0) => v.toLocaleString("lt-LT", { minimumFractionDigits: digits, maximumFractionDigits: Math.max(digits, 3) });

/** "Miesto gijos (2 sąsk., 1 kreditinė): 1 559,68 € ÷ 26 039,731 kWh = 0,0599 €/kWh" */
export function heatingExplain(e: HeatingInputs): string {
  const where = e.sourceName ? ` (objekto „${e.sourceName}“ Tiekėjuose)` : "";
  if (e.invoices === 0) return `Miesto gijų sąskaitos už šį mėnesį dar nėra${where}.`;
  if (e.heatNetMilli === null) return `Miesto gijų sąskaitoje neperskaitytos šilumos (kWh) eilutių sumos${where} — įkelkite PDF.`;
  if (!e.kwh) return `Miesto gijų sąskaitoje nėra šilumos kWh${where}.`;
  const count = e.invoices > 1 ? ` (${e.invoices} sąsk.${e.credits ? `, ${e.credits} kreditinė` : ""})` : "";
  const v = heatingPriceMicro(e);
  return `Miesto gijos${count}${where}: šiluma ${n(e.heatNetMilli / 1000, 2)} € ÷ ${n(e.kwh)} kWh = ${v === null ? "—" : n(v / 1e6, 4)} €/kWh be PVM`;
}
