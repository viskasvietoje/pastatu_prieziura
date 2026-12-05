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
  /** Something about this block we couldn't read with confidence. */
  warning?: string;
};

export type EsoStatement = {
  series: string | null;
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
    const warnings: string[] = [];
    if (/[+-]WsumT[2-9]/.test(part)) warnings.push("kelių laiko zonų skaitiklis — paimta tik T1 zona");
    if (Math.abs(to - from - difference) > 0.001) warnings.push("„iki − nuo“ nesutampa su skirtumu (galimai keistas skaitiklis)");
    if (warnings.length) entry.warning = warnings.join("; ");
    entries.push(entry);
  }

  // Objects appear again in the power-charge section, without readings.
  const read = new Set(entries.map((e) => e.objectNr));
  const seen = new Set<string>();
  const missing = unreadable.filter((u) => !read.has(u.objectNr) && !seen.has(u.objectNr) && seen.add(u.objectNr));
  return { series, entries, unreadable: missing };
}
