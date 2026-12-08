/**
 * Parses the text of an ESO "Elektros energijos persiuntimo išplėstinė
 * skaičiuotė" (as produced by `pdftotext -layout`) into one entry per object.
 */

export type EsoEntry = {
  objectNr: string;
  /** e.g. "LAIPTINĖ A KORPUSAS" or "Kaminkelio g. 29-C5-07 PROJEKTINIS, ..." */
  description: string;
  /** "C5-07" when the address names a projected apartment. */
  projectNumber: string | null;
  meterNumber: string | null;
  year: number;
  month: number;
  from: number;
  to: number;
  difference: number;
  /** A day/night meter: the night zone (+WsumT2); the fields above are the day zone (T1). */
  night?: { from: number; to: number; difference: number };
  /** Something about this block we couldn't read with confidence. */
  warning?: string;
};

/** The statement's totals (last page) — what the building pays ESO for the month. */
export type EsoTotals = {
  /** „Iš viso aktyvioji suvartota“, kWh: every object on the contract. */
  kwh: number | null;
  /** „Priskaičiuota už el. energiją ir persiuntimo paslaugas“, without VAT. */
  netMilli: number | null;
  /** „Iš viso“ with VAT. */
  totalMilli: number | null;
  /** „Iš viso STO galios dedamoji“, kW·mėn. */
  powerKw: number | null;
  /** Sum of the objects' power charges („už STO galios dedamąją … Eur“), without VAT. */
  powerFeeNetMilli: number | null;
};

/** One object's power charge („Priskaitymai už galią“), without VAT. */
export type EsoPowerFee = { objectNr: string; kw: number; netMilli: number };

export type EsoStatement = {
  series: string | null;
  totals: EsoTotals;
  /** Power charges per object. */
  powerFees: EsoPowerFee[];
  entries: EsoEntry[];
  /** Object blocks with no active-energy (+WsumT1) line we could read. */
  unreadable: Array<{ objectNr: string; description: string }>;
};

const MONTHS_GENITIVE = [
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

const NUMBER = /^-?\d{1,3}(?: \d{3})*(?:,\d+)?$|^-?\d+(?:,\d+)?$/;
const toNumber = (s: string) => Number(s.replace(/ /g, "").replace(",", "."));

export const normalizeMeter = (s: string) => s.replace(/\s/g, "").toUpperCase();
/**
 * Meter number for matching: digits only, no leading zeros. ESO prints
 * "SAG1030100529190", the sheets and the unit card often just "1030100529190".
 */
export const meterKey = (s: string) => s.replace(/\D/g, "").replace(/^0+/, "");

/**
 * "29-C5-07 PROJEKTINIS", "29-CO-03 PROJEKTINIS" (letter O for zero),
 * "29-B2-01PROJEKTINIS", "29-C0-02 PROEKTINIS", "BUTAS NR.B3-03 PROJEKTINIS" → "C5-07" etc.
 */
export function projectNumberOf(header: string): string | null {
  const m = /(?:\d-|NR\.?\s*)([A-ZĄČĘĖĮŠŲŪŽ])([0-9O]{1,2})-(\d{1,3})(?![\d-])/i.exec(header);
  return m ? `${m[1].toUpperCase()}${m[2].toUpperCase().replace(/O/g, "0")}-${m[3]}` : null;
}

/** "Už lapkričio mėn." + the certificate date → the billed month. */
function billedPeriod(block: string): { year: number; month: number } | null {
  const date = /Pažyma surašyta (\d{4})-(\d{2})-\d{2}/.exec(block);
  const name = /Už (\S+) mėn\./.exec(block);
  if (!date) return null;
  const issuedYear = Number(date[1]);
  const issuedMonth = Number(date[2]);
  const idx = name ? MONTHS_GENITIVE.indexOf(name[1].toLowerCase()) : -1;
  if (idx === -1) return { year: issuedYear, month: issuedMonth };
  const month = idx + 1;
  // A December bill issued in January belongs to the previous year.
  return { year: month > issuedMonth ? issuedYear - 1 : issuedYear, month };
}

export function parseEsoText(text: string): EsoStatement {
  const series = /Serija\s+(\S+\s+Nr\.\s+\d+)/.exec(text)?.[1] ?? null;
  const parts = text.split(/^\s*Obj\. Nr\.:/m).slice(1);
  const entries: EsoEntry[] = [];
  const unreadable: EsoStatement["unreadable"] = [];

  for (const part of parts) {
    const lines = part.split("\n");
    const header = lines[0];
    const objectNr = /^\s*(\d+)/.exec(header)?.[1] ?? "?";
    const description = header
      .replace(/^\s*\d+\s+/, "")
      .split(/\s{2,}/)
      .filter(Boolean)
      .slice(1)
      .join(" · ");
    const projectNumber = projectNumberOf(header);
    const period = billedPeriod(part);

    const i = lines.findIndex((l) => /\+WsumT1/.test(l));
    if (i === -1 || !period) {
      unreadable.push({ objectNr, description });
      continue;
    }

    const tokens = lines[i].trim().split(/\s{2,}/);
    const scaleAt = tokens.findIndex((t) => t.endsWith("+WsumT1"));
    const numbers = tokens.slice(scaleAt + 1).filter((t) => NUMBER.test(t));
    if (numbers.length < 3) {
      unreadable.push({ objectNr, description });
      continue;
    }
    const [to, from, difference] = numbers.slice(0, 3).map(toNumber);

    // The meter number wraps onto the next line: "SAG1030100" / "505045".
    let meterNumber: string | null = null;
    const head = tokens[scaleAt - 1];
    if (head && /^[A-Z]{2,}\d+$/i.test(head)) {
      const cont = lines[i + 1]?.trim().split(/\s{2,}/)[0];
      meterNumber = normalizeMeter(head + (cont && /^\d+$/.test(cont) ? cont : ""));
    }

    const entry: EsoEntry = {
      objectNr,
      description,
      projectNumber,
      meterNumber,
      ...period,
      from,
      to,
      difference,
    };
    // The night zone of a day/night meter: its first +WsumT2 line.
    const j = lines.findIndex((l) => /\+WsumT2/.test(l));
    if (j !== -1) {
      const t2 = lines[j].trim().split(/\s{2,}/);
      const at = t2.findIndex((t) => t.endsWith("+WsumT2"));
      const nums = t2.slice(at + 1).filter((t) => NUMBER.test(t)).slice(0, 3).map(toNumber);
      if (nums.length === 3) entry.night = { to: nums[0], from: nums[1], difference: nums[2] };
    }
    const warnings: string[] = [];
    if (/[+-]WsumT[3-9]/.test(part) || (/\+WsumT2/.test(part) && !entry.night)) warnings.push("kelių laiko zonų skaitiklis — paimta tik T1 zona");
    if (entry.night && Math.abs(entry.night.to - entry.night.from - entry.night.difference) > 0.001) warnings.push("naktinio tarifo „iki − nuo“ nesutampa su skirtumu");
    if (Math.abs(to - from - difference) > 0.001) warnings.push("„iki − nuo“ nesutampa su skirtumu (galimai keistas skaitiklis)");
    if (warnings.length) entry.warning = warnings.join("; ");
    entries.push(entry);
  }

  // Objects appear again in the power-charge section, without readings.
  const read = new Set(entries.map((e) => e.objectNr));
  const seen = new Set<string>();
  const missing = unreadable.filter((u) => !read.has(u.objectNr) && !seen.has(u.objectNr) && seen.add(u.objectNr));
  return { series, entries, unreadable: missing, totals: parseTotals(text), powerFees: parsePowerFees(text) };
}

/** Each „Iš viso: už STO galios dedamąją X kW*mėn, Y Eur“ belongs to the object named last before it. */
export function parsePowerFees(text: string): EsoPowerFee[] {
  const fees: EsoPowerFee[] = [];
  let object: string | null = null;
  for (const line of text.replace(/\u00a0/g, " ").split("\n")) {
    const o = /Obj\. Nr\.:\s*(\d+)/.exec(line);
    if (o) object = o[1];
    const f = /už STO galios dedamąją\s+([\d.,\s]+?)\s*kW\*mėn,\s*([\d.\s]+,\d{2})\s*Eur/.exec(line);
    if (f && object) fees.push({ objectNr: object, kw: ltNumber(f[1]), netMilli: Math.round(ltNumber(f[2]) * 1000) });
  }
  return fees;
}

/** "1 716,77" / "2.077,29" / "5.284" → number. */
function ltNumber(s: string): number {
  const t = s.replace(/\s/g, "");
  return Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t.replace(/\./g, ""));
}

function parseTotals(text: string): EsoTotals {
  const flat = text.replace(/\u00a0/g, " ");
  const n = (re: RegExp) => {
    const m = re.exec(flat);
    return m ? ltNumber(m[1]) : null;
  };
  const milli = (v: number | null) => (v === null || !Number.isFinite(v) ? null : Math.round(v * 1000));
  let power = 0;
  let found = false;
  for (const m of flat.matchAll(/už STO galios dedamąją\s+[\d.,\s]+kW\*mėn,\s*([\d.\s]+,\d{2})\s*Eur/g)) {
    power += ltNumber(m[1]);
    found = true;
  }
  return {
    kwh: n(/Iš viso aktyvioji suvartota:\s*([\d.\s]*\d)\s*kWh/),
    netMilli: milli(n(/Priskaičiuota už el\. energiją ir persiuntimo paslaugas:\s*([\d.\s]*\d,\d{2})/)),
    totalMilli: milli(n(/PVM \d+%:\s*[\d.\s]*\d,\d{2}\s+Iš viso:\s*([\d.\s]*\d,\d{2})/)),
    powerKw: n(/Iš viso STO galios dedamoji:\s*([\d.\s]*\d(?:,\d+)?)\s*kW/),
    powerFeeNetMilli: found ? Math.round(power * 1000) : null,
  };
}
