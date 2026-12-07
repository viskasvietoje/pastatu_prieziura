/**
 * Reads what we need from an old invoice PDF (its text from pdftotext) and
 * its Drive file name ("SF KMN A0-01 26.10.pdf": apartment code + service period).
 */

const GENITIVE_MONTHS = [
  "sausio",
  "vasario",
  "kovo",
  "balandžio",
  "gegužės",
  "birželio",
  "liepos",
  "rugpjūčio",
  "rugsėjo",
  "spalio",
  "lapkričio",
  "gruodžio",
];

export type InvoicePdfInfo = {
  code: string | null;
  year: number | null;
  month: number | null;
  series: string | null;
  number: number | null;
  issueDate: string | null; // YYYY-MM-DD
  dueDate: string | null;
  grandTotalMilli: number | null;
};

const money = (s: string) => Math.round(Number(s.replace(/\s/g, "").replace(",", ".")) * 1000);

export function parseInvoiceFileName(name: string) {
  // "A0-01", "C1-11"; Fontanų Namai's commercial units "K-ABBA".
  const code = (/([A-Z]\d+-\d+)/i.exec(name) ?? /\b(K-[A-Z]{2,})\b/i.exec(name))?.[1]?.toUpperCase() ?? null;
  const p = /(\d{2})\.(\d{2})(?:\.pdf)?$/i.exec(name.trim()) ?? /(\d{2})[._-](\d{2})\D*$/.exec(name.replace(/\.pdf$/i, ""));
  const month = p ? Number(p[2]) : null;
  return {
    code,
    year: p && month && month >= 1 && month <= 12 ? 2000 + Number(p[1]) : null,
    month: p && month && month >= 1 && month <= 12 ? month : null,
  };
}

export function parseInvoiceText(text: string): Omit<InvoicePdfInfo, "code" | "year" | "month"> & {
  periodYear: number | null;
  periodMonth: number | null;
  /** First month when the invoice covers several ("Už 2025m. sausio - vasario mėn."). */
  periodFromYear: number | null;
  periodFromMonth: number | null;
} {
  const flat = text.replace(/ /g, " ");

  // "Serija KMN Nr. 10179", "KMN-10179", "MNK Nr.10179"
  const num =
    /Serija\s*:?\s*([A-ZĄČĘĖĮŠŲŪŽ]{2,5})\s*(?:Nr\.?|numeris)\s*:?\s*(\d{2,7})/i.exec(flat) ??
    /\b(MNK|KMN|ROM|FON|NMKE47|NME47|E47)\s*(?:-|Nr\.?)?\s*(\d{3,7})\b/i.exec(flat);

  // Issue date: the first date that is not the payment term ("apmokėjimo terminas").
  const DATE = /\b(20\d{2})[-.](\d{2})[-.](\d{2})\b/;
  const lines = flat.split("\n");
  const termLine = lines.find((l) => /termin/i.test(l) && DATE.test(l));
  const due = termLine ? DATE.exec(termLine) : null;
  const dateLine = lines.find((l) => !/termin/i.test(l) && DATE.test(l));
  const date = dateLine ? DATE.exec(dateLine) : null;

  // The "Bendra suma" line; the last amount on it is the total.
  let total: number | null = null;
  const totalLine = flat.split("\n").find((l) => /Bendra\s+suma/i.test(l));
  if (totalLine) {
    const amounts = totalLine.match(/-?\d[\d ]*[.,]\d{2}\b/g);
    if (amounts) total = money(amounts[amounts.length - 1]);
  }

  // "už 2026 m. spalio mėn.", or several months: "Už 2025m. sausio - vasario mėn.",
  // "Už 2024 m. gruodžio - 2025 m. sausio mėn.". The period is the last month.
  const M = GENITIVE_MONTHS.join("|");
  const period = new RegExp(`(20\\d{2})\\s*m\\.?\\s*(${M})(?:\\s*(?:-|–|—|iki)\\s*(?:(20\\d{2})\\s*m\\.?\\s*)?(${M}))?`, "i").exec(flat);
  const monthNo = (m: string) => GENITIVE_MONTHS.indexOf(m.toLowerCase()) + 1;
  let fromYear: number | null = null;
  let fromMonth: number | null = null;
  let toYear: number | null = null;
  let toMonth: number | null = null;
  if (period) {
    fromYear = Number(period[1]);
    fromMonth = monthNo(period[2]);
    toYear = fromYear;
    toMonth = fromMonth;
    if (period[4]) {
      toMonth = monthNo(period[4]);
      toYear = period[3] ? Number(period[3]) : toMonth < fromMonth ? fromYear + 1 : fromYear;
    }
  }
  const several = toYear !== null && (toYear !== fromYear || toMonth !== fromMonth);

  return {
    series: num ? num[1].toUpperCase() : null,
    number: num ? Number(num[2]) : null,
    issueDate: date ? `${date[1]}-${date[2]}-${date[3]}` : null,
    dueDate: due ? `${due[1]}-${due[2]}-${due[3]}` : null,
    grandTotalMilli: total,
    periodYear: toYear,
    periodMonth: toMonth,
    periodFromYear: several ? fromYear : null,
    periodFromMonth: several ? fromMonth : null,
  };
}
