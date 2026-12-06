/** Whether a unit gets an invoice, and for which months („Rašoma sąskaita“ nuo … iki …). */
export type UnitInvoicing = {
  issueInvoice: boolean;
  invoiceFromYear: number | null;
  invoiceFromMonth: number | null;
  invoiceToYear: number | null;
  invoiceToMonth: number | null;
};

const key = (y: number | null, m: number | null) => (y === null || m === null ? null : y * 12 + m - 1);
const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;

/** true when the unit is invoiced for the month (year, month); an empty bound is open. */
export function invoicedFor(u: UnitInvoicing, year: number, month: number): boolean {
  if (!u.issueInvoice) return false;
  const k = year * 12 + month - 1;
  const from = key(u.invoiceFromYear, u.invoiceFromMonth);
  const to = key(u.invoiceToYear, u.invoiceToMonth);
  return (from === null || k >= from) && (to === null || k <= to);
}

/** "rašoma sąskaita", "rašoma sąskaita nuo 2026-12", "… nuo 2026-12 iki 2027-01", or null. */
export function invoicingLabel(u: UnitInvoicing): string | null {
  if (!u.issueInvoice) return null;
  const from = u.invoiceFromYear !== null && u.invoiceFromMonth !== null ? ` nuo ${ym(u.invoiceFromYear, u.invoiceFromMonth)}` : "";
  const to = u.invoiceToYear !== null && u.invoiceToMonth !== null ? ` iki ${ym(u.invoiceToYear, u.invoiceToMonth)}` : "";
  return `rašoma sąskaita${from}${to}`;
}

/** "2026-12" → [2026, 12]; "" → [null, null]; anything else → undefined. */
export function parseMonthInput(v: FormDataEntryValue | null): [number | null, number | null] | undefined {
  const s = String(v ?? "").trim();
  if (s === "") return [null, null];
  const m = /^(\d{4})-(\d{2})$/.exec(s);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return undefined;
  return [Number(m[1]), Number(m[2])];
}

/** [2026, 12] → "2026-12" for an <input type="month">. */
export const monthInputValue = (y: number | null | undefined, m: number | null | undefined) =>
  y == null || m == null ? "" : ym(y, m);
