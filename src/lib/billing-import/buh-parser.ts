/**
 * Reads one "A Buh" / "B Buh" / "C Buh" tab of the Monopolio namai ledger.
 *
 * Layout (as used by the komunalinių sąskaitų sistema):
 * - row 1: headers; month columns are labelled "YY-MM";
 * - every apartment takes two rows: the top one has its code in column B and,
 *   in each month column, the invoice total ("Bendra suma") issued that month;
 *   the row below holds that month's bank payments as a formula "=a+b+c";
 * - column K (merged over both rows) is the balance, NEGATIVE = debt.
 *
 * The „Romvista“ tab is the same, but keeps VISO in C and the balance („Skola“)
 * in D: the columns headed „VISO“ and „Skola“/„Likutis“ are used when the
 * header has them, J and K otherwise.
 *
 * Fontanų Namai's ledger: the code in the column headed „Butas“ (A), the
 * balance in „Skolos“, and „Likučiai“ — the debt the ledger started with (top
 * row; the bottom row is what was paid of it).
 */

export type BuhMonth = {
  year: number;
  month: number;
  /** Invoice total issued in this month, in milli-EUR. */
  invoicedMilli: number | null;
  /** Individual payments written into this month's cell, in milli-EUR. */
  paymentsMilli: number[];
  /** The payment cell was not a plain sum of numbers; its value was taken as one payment. */
  paymentsFormulaComplex: boolean;
};

export type BuhApartment = {
  code: string;
  tab: string;
  /** Our sign: positive = debt, negative = overpayment (milli-EUR). */
  balanceMilli: number | null;
  /** Column J (VISO): the sheet's own totals of invoices (top row) and payments (bottom row). */
  totalInvoicedMilli: number | null;
  totalPaidMilli: number | null;
  /** „Likučiai“: debt before the first month column (positive = debt), when the tab has it. */
  openingMilli: number | null;
  /** What the row says about the unit, where the tab has such columns (m2, Savininkas, Mail, Parkavimo vieta). */
  details: { area: number | null; owner: string | null; email: string | null; parking: string | null };
  months: BuhMonth[];
};

export type BuhTab = {
  tab: string;
  monthColumns: Array<{ col: number; year: number; month: number; label: string }>;
  /** Where VISO and the balance were read from. */
  columns: BuhColumns;
  apartments: BuhApartment[];
};

const CODE = /^[A-ZĄČĘĖĮŠŲŪŽ]\d*-[A-Z0-9]+$/i;
// "25-1" (2025 tabs) and "26-01" (2026) are both used.
const MONTH = /^(\d{2}|\d{4})[-.](\d{1,2})$/;
/** Where the VISO totals and the balance are (0-based); "A Buh" tabs: J and K. */
export type BuhColumns = { total: number; balance: number };
const DEFAULT_COLUMNS: BuhColumns = { total: 9, balance: 10 };

const toMilli = (eur: number) => Math.round(eur * 1000);

function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.replace(/\s/g, "").replace(",", "."));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * "=12.11+0.65-3" → [12.11, 0.65, -3]. Returns null for anything that is not
 * a plain sum of literal numbers (cell references, functions…).
 */
export function parseSumFormula(raw: unknown): number[] | null {
  if (raw === null || raw === undefined || raw === "") return [];
  if (typeof raw === "number") return [raw];
  const s = String(raw).trim();
  if (!s.startsWith("=")) {
    const n = num(s);
    return n === null ? null : [n];
  }
  const body = s.slice(1).replace(/\s/g, "").replace(/,/g, ".");
  if (body === "") return [];
  if (!/^[+-]?\d+(\.\d+)?([+-]\d+(\.\d+)?)*$/.test(body)) return null;
  return body.split(/(?=[+-])/).map(Number);
}

/**
 * @param values  the tab read with valueRenderOption=UNFORMATTED_VALUE
 * @param formulas the same range read with valueRenderOption=FORMULA
 * @param formatted the same range as displayed (FORMATTED_VALUE) — month
 *   headers typed as dates are only recognisable this way
 */
export function parseBuhTab(
  tab: string,
  values: unknown[][],
  formulas: unknown[][],
  formatted?: unknown[][],
  /** Given columns win over the header's. */
  columns?: Partial<BuhColumns>
): BuhTab {
  // The header is the first row (of the top few) with at least two month labels.
  const shown = formatted ?? values;
  const monthsIn = (row: unknown[] | undefined) => {
    const out: BuhTab["monthColumns"] = [];
    (row ?? []).forEach((cell, col) => {
      const m = MONTH.exec(String(cell ?? "").trim());
      const month = m ? Number(m[2]) : 0;
      if (m && month >= 1 && month <= 12) {
        const year = m[1].length === 2 ? 2000 + Number(m[1]) : Number(m[1]);
        out.push({ col, year, month, label: `${String(year).slice(2)}-${String(month).padStart(2, "0")}` });
      }
    });
    return out;
  };
  let headerRow = 0;
  let monthColumns: BuhTab["monthColumns"] = [];
  for (let r = 0; r < Math.min(6, shown.length); r++) {
    const found = monthsIn(shown[r]);
    if (found.length >= 2) {
      headerRow = r;
      monthColumns = found;
      break;
    }
  }

  const header = (shown[headerRow] ?? []).map((c) => String(c ?? "").trim().toLowerCase());
  const headed = (re: RegExp) => {
    const i = header.findIndex((h) => re.test(h));
    return i === -1 ? undefined : i;
  };
  // No VISO at all (-1) when the default J is a month column.
  const TOTAL_COL =
    columns?.total ?? headed(/^viso$/) ?? (monthColumns.some((c) => c.col === DEFAULT_COLUMNS.total) ? -1 : DEFAULT_COLUMNS.total);
  const BALANCE_COL = columns?.balance ?? headed(/^(skola|skolos|likutis)$/) ?? DEFAULT_COLUMNS.balance;
  // The code: B in the Buh tabs; elsewhere the column headed „Butas“ — whichever holds codes.
  const holdsCodes = (col: number | undefined) =>
    col !== undefined && values.slice(headerRow + 1).some((row) => CODE.test(String(row?.[col] ?? "").trim()));
  const CODE_COL = [headed(/^(butas|patalpa|kodas)$/), 1, 0].find(holdsCodes) ?? 1;
  const OPENING_COL = headed(/^likučiai$/);
  const AREA_COL = headed(/^(m2|m²|plotas)$/);
  const OWNER_COL = headed(/^(savininkas|nuomininkas|gyventojas)$/);
  const EMAIL_COL = headed(/^(mail|e-?mail|el\. ?paštas)$/);
  const PARKING_COL = headed(/^parkavimo/);
  const text = (row: unknown[], col: number | undefined) => (col === undefined ? null : String(row[col] ?? "").trim() || null);

  const apartments: BuhApartment[] = [];
  for (let r = headerRow + 1; r < values.length; r++) {
    const code = String(values[r]?.[CODE_COL] ?? "").trim();
    if (!CODE.test(code)) continue;

    const top = values[r] ?? [];
    const bottomValues = values[r + 1] ?? [];
    const bottomFormulas = formulas[r + 1] ?? [];
    const balance = num(top[BALANCE_COL]);

    const months: BuhMonth[] = [];
    for (const mc of monthColumns) {
      const invoiced = num(top[mc.col]);
      let terms = parseSumFormula(bottomFormulas[mc.col]);
      let complex = false;
      if (terms === null) {
        const v = num(bottomValues[mc.col]);
        terms = v === null ? [] : [v];
        complex = true;
      }
      const paymentsMilli = terms.map(toMilli).filter((m) => m !== 0);
      if (invoiced === null && paymentsMilli.length === 0) continue;
      months.push({
        year: mc.year,
        month: mc.month,
        invoicedMilli: invoiced === null ? null : toMilli(invoiced),
        paymentsMilli,
        paymentsFormulaComplex: complex,
      });
    }

    apartments.push({
      code: code.toUpperCase(),
      tab,
      balanceMilli: balance === null ? null : -toMilli(balance),
      totalInvoicedMilli: num(top[TOTAL_COL]) === null ? null : toMilli(num(top[TOTAL_COL])!),
      totalPaidMilli: num(bottomValues[TOTAL_COL]) === null ? null : toMilli(num(bottomValues[TOTAL_COL])!),
      details: {
        area: AREA_COL === undefined ? null : num(top[AREA_COL]),
        owner: text(top, OWNER_COL),
        email: text(top, EMAIL_COL),
        parking: text(top, PARKING_COL),
      },
      openingMilli:
        OPENING_COL === undefined || (num(top[OPENING_COL]) === null && num(bottomValues[OPENING_COL]) === null)
          ? null
          : toMilli((num(top[OPENING_COL]) ?? 0) - (num(bottomValues[OPENING_COL]) ?? 0)),
      months,
    });
    r++; // skip the payments row
  }

  return { tab, monthColumns, columns: { total: TOTAL_COL, balance: BALANCE_COL }, apartments };
}
