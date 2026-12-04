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
  const code = /([A-Z]\d+-\d+)/i.exec(name)?.[1]?.toUpperCase() ?? null;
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
} {
  const flat = text.replace(/ /g, " ");

  // "Serija KMN Nr. 10179", "KMN-10179", "MNK Nr.10179"
  const num =
    /Serija\s*:?\s*([A-ZĄČĘĖĮŠŲŪŽ]{2,5})\s*(?:Nr\.?|numeris)\s*:?\s*(\d{2,7})/i.exec(flat) ??
    /\b(MNK|KMN|ROM|E47)\s*(?:-|Nr\.?)?\s*(\d{3,7})\b/i.exec(flat);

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

  // "už 2026 m. spalio mėn."
  const period = new RegExp(`(20\\d{2})\\s*m\\.?\\s*(${GENITIVE_MONTHS.join("|")})`, "i").exec(flat);

  return {
    series: num ? num[1].toUpperCase() : null,
    number: num ? Number(num[2]) : null,
    issueDate: date ? `${date[1]}-${date[2]}-${date[3]}` : null,
    dueDate: due ? `${due[1]}-${due[2]}-${due[3]}` : null,
    grandTotalMilli: total,
    periodYear: period ? Number(period[1]) : null,
    periodMonth: period ? GENITIVE_MONTHS.indexOf(period[2].toLowerCase()) + 1 : null,
  };
}
