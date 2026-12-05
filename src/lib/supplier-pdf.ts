/**
 * Recognises a supplier's PDF (as text from `pdftotext -layout`) and reads the
 * invoice amounts: ESO „PVM sąskaita faktūra už persiuntimo paslaugas“,
 * ESO „išplėstinė skaičiuotė“ (the same invoice per object – used as a check)
 * and Enefit „PVM sąskaita faktūra“.
 */
import type { Supplier } from "@prisma/client";
import { parseEsoText } from "@/lib/eso-parser";

export type ParsedSupplierPdf = {
  supplier: Supplier;
  /** "invoice" – the invoice itself; "statement" – ESO išplėstinė skaičiuotė. */
  kind: "invoice" | "statement";
  year: number;
  month: number;
  number: string | null;
  issueDate: string | null; // YYYY-MM-DD
  netMilli: number;
  vatMilli: number;
  totalMilli: number;
  powerFeeNetMilli: number | null;
  kwh: number | null;
};

const MONTHS_GENITIVE = [
  "sausio", "vasario", "kovo", "balandžio", "gegužės", "birželio",
  "liepos", "rugpjūčio", "rugsėjo", "spalio", "lapkričio", "gruodžio",
];

/** "1 716,77" / "2.077,29" / "4 491" → number. */
function ltNumber(s: string): number {
  const t = s.replace(/\s/g, "");
  return Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t.replace(/\./g, ""));
}
const milli = (s: string) => Math.round(ltNumber(s) * 1000);
const AMOUNT = String.raw`(-?\d{1,3}(?:[ .]\d{3})*,\d{2})`;

function pick(text: string, re: RegExp): string | null {
  return re.exec(text)?.[1] ?? null;
}

function esoInvoice(text: string): ParsedSupplierPdf | null {
  const per = /Per (\d{4}) m\. (\S+) mėn\. priskaičiuota\s+([\d .]+,\d{2})\s*Eur/.exec(text);
  const net = pick(text, new RegExp(`Suma be PVM\\s+${AMOUNT}\\s*Eur`));
  const vat = pick(text, new RegExp(`PVM \\d+%\\s+${AMOUNT}\\s*Eur`));
  if (!per || !net || !vat) return null;
  const month = MONTHS_GENITIVE.indexOf(per[2].toLowerCase()) + 1;
  if (month === 0) return null;

  // Items: the name can wrap above and below the "kWh  4 491  0,029200  131,14" line.
  const lines = text.split("\n");
  let kwh = 0;
  let found = false;
  lines.forEach((line, i) => {
    const m = /(?:^|\s)kWh\s+(\d{1,3}(?: \d{3})*)\s+-?\d+,\d+\s+/.exec(line);
    if (!m) return;
    // A one-line item has its name in front of "kWh"; a wrapped one above and below it.
    const own = line.slice(0, m.index).trim();
    const name = own || `${lines[i - 1] ?? ""} ${lines[i + 1] ?? ""}`;
    if (/Persiuntimo/.test(name) && /paslauga/.test(name) && !/VIAP/.test(name) && /(?:persiuntimas|sunaud\.)/.test(name)) {
      kwh += ltNumber(m[1]);
      found = true;
    }
  });
  const fee = pick(text, new RegExp(`Galios dedamoji\\s+kW/mėn\\.\\s+[\\d ,]+?\\s+\\d+,\\d+\\s+${AMOUNT}`));
  const netMilli = milli(net);
  const vatMilli = milli(vat);
  return {
    supplier: "ESO",
    kind: "invoice",
    year: Number(per[1]),
    month,
    number: pick(text, /Serija\s+(\S+\s+Nr\.\s+\d+)/)?.replace(/\s+Nr\.\s+/, " ") ?? null,
    issueDate: pick(text, /Išrašymo data\s*\|?\s*(\d{4}-\d{2}-\d{2})/),
    netMilli,
    vatMilli,
    totalMilli: milli(per[3]),
    powerFeeNetMilli: fee ? milli(fee) : null,
    kwh: found ? kwh : null,
  };
}

function esoStatement(text: string): ParsedSupplierPdf | null {
  const s = parseEsoText(text);
  const t = s.totals;
  if (s.entries.length === 0 || t.netMilli === null || t.totalMilli === null) return null;
  const counts = new Map<string, number>();
  for (const e of s.entries) counts.set(`${e.year}-${e.month}`, (counts.get(`${e.year}-${e.month}`) ?? 0) + 1);
  const [y, m] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0].split("-").map(Number);
  return {
    supplier: "ESO",
    kind: "statement",
    year: y,
    month: m,
    number: s.series?.replace(/\s+Nr\.\s+/, " ") ?? null,
    issueDate: pick(text, /Sąskaita išrašyta\s+(\d{4}-\d{2}-\d{2})/),
    netMilli: t.netMilli,
    vatMilli: t.totalMilli - t.netMilli,
    totalMilli: t.totalMilli,
    powerFeeNetMilli: t.powerFeeNetMilli,
    kwh: t.kwh,
  };
}

function enefitInvoice(text: string): ParsedSupplierPdf | null {
  const net = pick(text, new RegExp(`Suma be PVM:\\s+${AMOUNT}\\s*€`));
  const vat = pick(text, new RegExp(`PVM \\d+%:\\s+${AMOUNT}\\s*€`));
  const total = pick(text, new RegExp(`Iš viso:\\s+${AMOUNT}\\s*€`));
  const period = /(\d{4})-(\d{2})-\d{2}\s+-\s+\d{4}-\d{2}-\d{2}/.exec(text);
  const issue = pick(text, /Sąskaita išrašyta\s+(\d{4}-\d{2}-\d{2})/);
  if (!net || !vat || !total) return null;
  const [year, month] = period ? [Number(period[1]), Number(period[2])] : issue ? issue.split("-").map(Number) : [NaN, NaN];
  if (!year || !month) return null;
  const kwh = pick(text, /Bendras suvartotas elektros energijos kiekis:\s*([\d ]+)\s*kWh/);
  return {
    supplier: "ENEFIT",
    kind: "invoice",
    year,
    month,
    number: pick(text, /PVM sąskaita faktūra\s+([A-Z]+ \d+)/) ?? pick(text, /Serija\s+(\S+)\s+Nr\.\s+\d+/),
    issueDate: issue,
    netMilli: milli(net),
    vatMilli: milli(vat),
    totalMilli: milli(total),
    powerFeeNetMilli: null,
    kwh: kwh ? ltNumber(kwh) : null,
  };
}

export function parseSupplierPdfText(text: string): ParsedSupplierPdf | null {
  const flat = text.replace(/ /g, " ");
  if (/Enefit UAB/.test(flat) && /PVM sąskaita faktūra/.test(flat)) return enefitInvoice(flat);
  if (/IŠPLĖSTINĖ SKAIČIUOTĖ|išplėstinė skaičiuotė/.test(flat)) return esoStatement(flat);
  if (/Energijos skirstymo operatorius/.test(flat) && /PVM sąskaita faktūra/.test(flat)) return esoInvoice(flat);
  return null;
}
