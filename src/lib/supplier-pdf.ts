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
  /** Miesto gijos: heat, kWh; Vilniaus vandenys: water, m³. */
  quantity: number | null;
  /** Miesto gijos: the heat lines' (kWh) amount without VAT — not hot water m³ or the meter fee. */
  heatNetMilli?: number | null;
  /** Miesto gijos „KREDITINĖ“: recalculation of earlier months. */
  credit?: boolean;
  /** ESO statement: each object's power charge, without VAT. */
  powerFees?: Array<{ objectNr: string; netMilli: number }>;
  /** Enefit: each object's (ESO object number) consumption and amounts. */
  lines?: SupplierLine[];
};

/** One object of an Enefit invoice. */
export type SupplierLine = { objectNr: string; address: string; kwh: number; netMilli: number; totalMilli: number };

/** Enefit's detail: „Objekto adresas: … Objekto numeris: 12240049“ blocks, each with its kWh and sums. */
export function enefitLines(text: string): SupplierLine[] {
  const out: SupplierLine[] = [];
  const parts = text.split(/Objekto adresas:/).slice(1);
  for (const part of parts) {
    const head = /^\s*(.*?)\s+Objekto numeris:\s*(\d+)/.exec(part);
    if (!head) continue;
    const kwh = /Suvartota elektros energija\s+([\d ]+(?:,\d+)?)\s+kWh/.exec(part);
    const net = new RegExp(`Suma be PVM:\\s+${AMOUNT}`).exec(part);
    const total = new RegExp(`Iš viso su PVM:\\s+${AMOUNT}`).exec(part);
    out.push({
      objectNr: head[2],
      address: head[1].replace(/,\s*VILNIUS$/i, "").trim(),
      kwh: kwh ? ltNumber(kwh[1]) : 0,
      netMilli: net ? milli(net[1]) : 0,
      totalMilli: total ? milli(total[1]) : 0,
    });
  }
  return out;
}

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
/** "1 716,77", "2.077,29" or "2531,49". */
const AMOUNT = String.raw`(-?\d{1,3}(?:[ .]\d{3})+,\d{2}|-?\d+,\d{2})`;
/** Vilniaus vandenys prints "289,6" and "660,1". */
const AMOUNT_LOOSE = String.raw`(-?\d{1,3}(?:[ .]\d{3})+(?:,\d{1,2})?|-?\d+(?:,\d{1,2})?)`;

function pick(text: string, re: RegExp): string | null {
  return re.exec(text)?.[1] ?? null;
}

function esoInvoice(text: string): ParsedSupplierPdf | null {
  const per = /Per (\d{4}) m\. (\S+) mėn\. priskaičiuota\s+([\d .]+,\d{2})\s*Eur/.exec(text);
  const net = pick(text, new RegExp(`Suma be PVM\\s+${AMOUNT}\\s*Eur`));
  const vat = pick(text, new RegExp(`PVM \\d+%\\s+${AMOUNT}\\s*Eur`));
  if (!per || !net || !vat) return null;
  const month = monthOf(per[2]);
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
    quantity: null,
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
    quantity: null,
    powerFees: s.powerFees,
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
    quantity: null,
    lines: enefitLines(text),
  };
}

/** Month name → 1..12, also when a letter came out wrong ("rugpjūĝio"). */
function monthOf(name: string): number {
  const key = (w: string) => w.toLowerCase().slice(0, 4).replace(/[^a-z]/g, "?");
  const i = MONTHS_GENITIVE.findIndex((m) => key(m) === key(name));
  return i + 1;
}

function periodOf(text: string): { year: number; month: number } | null {
  // "2026 m. spalio mėn." / "Už 2026 m. gegužės mėnesį"
  const m = /(\d{4}) m\. (\S+) mėn(?:\.|esį|esio)/.exec(text);
  const month = m ? monthOf(m[2]) : 0;
  if (m && month) return { year: Number(m[1]), month };
  // "Suteikta paslaugų per 2026 08 mėn."
  const n = /per (\d{4}) (\d{2}) mėn/.exec(text);
  return n ? { year: Number(n[1]), month: Number(n[2]) } : null;
}

/** Sums every "<label> … <amount>" line (several VAT rates). */
function sumLines(text: string, re: RegExp): number | null {
  let sum = 0;
  let found = false;
  for (const m of text.matchAll(re)) {
    sum += milli(m[1]);
    found = true;
  }
  return found ? sum : null;
}

/**
 * AB „Miesto gijos“ (earlier AB „Vilniaus šilumos tinklai“) PVM sąskaita faktūra:
 * heating, hot water. Two layouts: "Nr.26GJS032837" with kWh, and
 * "26GJS Nr. 41770" with MWh.
 */
function miestoGijosInvoice(full: string): ParsedSupplierPdf | null {
  // Page 1 only: the „detalizacija“ repeats the lines.
  // Page 1 up to its total: the „detalizacija“ and a second copy of the page repeat the lines.
  const page = full.split(/detalizacija|TARPUSAVIO ATSISKAITYMŲ/)[0];
  const end = new RegExp(`Iš viso,? Eur\\s+${AMOUNT}`, "i").exec(page);
  const text = end ? page.slice(0, end.index + end[0].length) : page;
  const period = periodOf(text);
  const net = sumLines(text, new RegExp(`\\d+\\s*% PVM tarifu apmokestinama suma,? Eur\\s+${AMOUNT}`, "gi"));
  const vat = sumLines(text, new RegExp(`\\d+\\s*% PVM,? Eur\\s+${AMOUNT}`, "gi"));
  const total = pick(text, new RegExp(`Iš viso,? Eur\\s+${AMOUNT}`, "i"));
  if (!period || net === null || vat === null || !total) return null;
  let heat = 0;
  let heatMilli = 0;
  let found = false;
  let priced = true;
  // A credit invoice's lines are negative.
  for (const m of text.matchAll(/^\s*\S.*?\s{2,}(kWh|MWh)\s+(-?[\d ]+(?:,\d+)?)\s{2,}(.*)$/gm)) {
    heat += ltNumber(m[2]) * (m[1] === "MWh" ? 1000 : 1);
    found = true;
    // "0,0599   937,03": the unit price, then the line's sum.
    const sum = new RegExp(`\\s{2,}${AMOUNT}\\s*$`).exec(` ${m[3]}`);
    if (sum) heatMilli += milli(sum[1]);
    else priced = false;
  }
  const nr = /SĄSKAITA FAKTŪRA\s+(?:Nr\.\s*(\S+)|(\S+)\s+Nr\.\s*(\d+))/i.exec(text);
  return {
    supplier: "MIESTO_GIJOS",
    kind: "invoice",
    ...period,
    number: nr ? (nr[1] ?? `${nr[2]} ${nr[3]}`) : null,
    issueDate: pick(text, /Sąskaitos data\s+(\d{4}-\d{2}-\d{2})/),
    netMilli: net,
    vatMilli: vat,
    totalMilli: milli(total),
    powerFeeNetMilli: null,
    kwh: null,
    quantity: found ? Math.round(heat * 1000) / 1000 : null,
    heatNetMilli: found && priced ? heatMilli : null,
    credit: /KREDITIN/i.test(text),
  };
}

/** UAB „Vilniaus vandenys“ PVM sąskaita faktūra (cold water, sewage, monthly fee). */
function vilniausVandenysInvoice(text: string): ParsedSupplierPdf | null {
  const period = periodOf(text);
  const net = sumLines(text, new RegExp(`Viso suma, apmokestinama PVM\\s+[\\d,]+%\\s+${AMOUNT_LOOSE}`, "g"));
  const vat = sumLines(text, new RegExp(`PVM Suma\\s+[\\d,]+%\\s+${AMOUNT_LOOSE}`, "g"));
  const total = pick(text, new RegExp(`Bendra suma,? EUR\\s+${AMOUNT_LOOSE}`, "i"));
  if (!period || net === null || vat === null || !total) return null;
  const serija = /Serija\s+(\S+)\s+Nr\.\s*(\d+)/.exec(text);
  const water = pick(text, /Vanduo, m³\s+([\d ]+(?:,\d+)?)/);
  return {
    supplier: "VILNIAUS_VANDENYS",
    kind: "invoice",
    ...period,
    number: serija ? `${serija[1]} ${serija[2]}` : null,
    issueDate: pick(text, /Serija\s+\S+\s+Nr\.\s*\d+\s+(\d{4}-\d{2}-\d{2})/),
    netMilli: net,
    vatMilli: vat,
    totalMilli: milli(total),
    powerFeeNetMilli: null,
    kwh: null,
    quantity: water ? ltNumber(water) : null,
  };
}

export function parseSupplierPdfText(text: string): ParsedSupplierPdf | null {
  const flat = text.replace(/ /g, " ");
  if (/Miesto gijos|Vilniaus šilumos tinklai/i.test(flat) && /SĄSKAITA FAKTŪRA/i.test(flat)) return miestoGijosInvoice(flat);
  if (/Vilniaus vandenys/.test(flat) && /PVM sąskaita faktūra/i.test(flat)) return vilniausVandenysInvoice(flat);
  if (/Enefit UAB/.test(flat) && /PVM sąskaita faktūra/.test(flat)) return enefitInvoice(flat);
  if (/IŠPLĖSTINĖ SKAIČIUOTĖ|išplėstinė skaičiuotė/.test(flat)) return esoStatement(flat);
  if (/Energijos skirstymo operatorius/.test(flat) && /PVM sąskaita faktūra/.test(flat)) return esoInvoice(flat);
  return null;
}
