/**
 * Parses one tab of the readings spreadsheet (AA / BB / CC layout):
 *
 *   row 1:  period labels over 3-column groups, e.g. "25-02-15", "25-02", "25-03"
 *   row 2:  ŠV | KV | VST under each period
 *   then:   one 3-row block per unit, project nr. (e.g. "A1-02") in column B;
 *           the block's first row holds the cumulative meter readings
 *           (the 2nd row is consumption, the 3rd a derived figure — both ignored).
 *
 * A label with a day ("25-02-15") is the starting reading taken before the
 * first full month, so it is stored as the previous month; a plain "25-02"
 * label is that month.
 */

export type SheetReading = {
  projectNumber: string;
  year: number;
  month: number;
  coldWater: number | null;
  hotWater: number | null;
  heating: number | null;
};

const PERIOD_RE = /^(\d{2})-(\d{2})(?:-(\d{2}))?$/;
const PROJECT_RE = /^[A-Za-z]+\d+-\d+$/;

function cell(rows: string[][], r: number, c: number): string {
  return String(rows[r]?.[c] ?? "").trim();
}

function toNumber(raw: string): number | null {
  if (!raw) return null;
  const n = Number(raw.replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

function normalizeLabel(raw: string): "cold" | "hot" | "heating" | null {
  const l = raw.toUpperCase().replace("Š", "S");
  if (l === "SV" || l === "VV") return "cold";
  if (l === "KV") return "hot";
  if (l === "VST") return "heating";
  return null;
}

type Period = {
  year: number;
  month: number;
  isStartReading: boolean;
  cols: { cold?: number; hot?: number; heating?: number };
};

export type SheetElectricity = {
  meterNumber: string;
  projectNumber: string;
  year: number;
  month: number;
  electricity: number;
};

export function normalizeMeterNumber(raw: string): string {
  return raw.replace(/\s/g, "").replace(/\.0+$/, "");
}

/**
 * Parses an electricity tab (AA-E / BB-E / CC-E layout):
 *   row 1:  one "YY-MM" label per column
 *   row 2:  totals (ignored)
 *   rows:   index | (blank) | project nr. | meter nr. | one value per month
 * Values are monthly kWh consumption, one cell per month.
 */
export function parseElectricitySheet(rows: string[][]): { readings: SheetElectricity[]; periods: string[] } {
  const periodCols: { col: number; year: number; month: number; label: string }[] = [];
  const labelRow = rows[0] ?? [];
  for (let c = 0; c < labelRow.length; c++) {
    const label = cell(rows, 0, c);
    const m = label.match(/^(\d{2})-(\d{2})$/);
    if (m) periodCols.push({ col: c, year: 2000 + Number(m[1]), month: Number(m[2]), label });
  }

  const readings: SheetElectricity[] = [];
  for (let r = 1; r < rows.length; r++) {
    let projectCol = -1;
    for (let c = 0; c < 5; c++) {
      if (PROJECT_RE.test(cell(rows, r, c))) {
        projectCol = c;
        break;
      }
    }
    if (projectCol === -1) continue;
    const meterNumber = normalizeMeterNumber(cell(rows, r, projectCol + 1));
    if (!meterNumber) continue;

    for (const p of periodCols) {
      const value = toNumber(cell(rows, r, p.col));
      if (value === null) continue;
      readings.push({
        meterNumber,
        projectNumber: cell(rows, r, projectCol),
        year: p.year,
        month: p.month,
        electricity: value,
      });
    }
  }

  return { readings, periods: periodCols.map((p) => p.label) };
}

export function parseReadingsSheet(rows: string[][]): { readings: SheetReading[]; periods: string[] } {
  const labelRow = rows[0] ?? [];
  const periods: Period[] = [];
  const periodLabels: string[] = [];

  for (let c = 0; c < labelRow.length; c++) {
    const m = cell(rows, 0, c).match(PERIOD_RE);
    if (!m) continue;
    let year = 2000 + Number(m[1]);
    let month = Number(m[2]);
    const isStartReading = Boolean(m[3]);
    if (isStartReading) {
      month -= 1;
      if (month === 0) {
        month = 12;
        year -= 1;
      }
    }
    const cols: Period["cols"] = {};
    for (let k = c; k < c + 3; k++) {
      const kind = normalizeLabel(cell(rows, 1, k));
      if (kind) cols[kind] = k;
    }
    periods.push({ year, month, isStartReading, cols });
    periodLabels.push(cell(rows, 0, c));
  }

  // A month-labelled column beats a start reading that was shifted into the same month.
  const byMonth = new Map<string, Period>();
  for (const p of periods) {
    const key = `${p.year}-${p.month}`;
    const existing = byMonth.get(key);
    if (!existing || (existing.isStartReading && !p.isStartReading)) byMonth.set(key, p);
  }
  const effective = [...byMonth.values()];

  const readings: SheetReading[] = [];
  for (let r = 2; r < rows.length; r++) {
    const projectNumber = cell(rows, r, 1);
    if (!PROJECT_RE.test(projectNumber)) continue;

    // Normally the project nr. sits in the block's first row (merged cell);
    // if that row has no readings but the row above does, use the row above.
    let readingRow = r;
    const hasValues = (row: number) =>
      effective.some((p) => Object.values(p.cols).some((c) => toNumber(cell(rows, row, c!)) !== null));
    if (!hasValues(r) && r > 2 && hasValues(r - 1) && !PROJECT_RE.test(cell(rows, r - 1, 1))) {
      readingRow = r - 1;
    }

    for (const p of effective) {
      const coldWater = p.cols.cold !== undefined ? toNumber(cell(rows, readingRow, p.cols.cold)) : null;
      const hotWater = p.cols.hot !== undefined ? toNumber(cell(rows, readingRow, p.cols.hot)) : null;
      const heating = p.cols.heating !== undefined ? toNumber(cell(rows, readingRow, p.cols.heating)) : null;
      if (coldWater === null && hotWater === null && heating === null) continue;
      readings.push({ projectNumber, year: p.year, month: p.month, coldWater, hotWater, heating });
    }
  }

  return { readings, periods: periodLabels };
}

export type WaterRow = { code: string; year: number; month: number; coldWater: number | null; hotWater: number | null };

/**
 * Parses the old water tab of Fontanų Namai („Senas Rimo failas“, one per
 * korpusas):
 *
 *   rows 1–2:  per month a 3-column group — the meter reading („IKI“), the
 *              consumption and the sum; the month („26.11“) sits above the
 *              reading or above the consumption column, „IKI“ marks the reading
 *   then:      a 2-row block per unit — K.V. (hot) and Š.V. (cold) in the
 *              marker column; the unit („C1 11“ / „D3-11“) left of it in the
 *              block's first row. Rows without a unit code (shops) are skipped.
 *
 * Months go from the newest (left) to the oldest (right).
 */
/** „Ūkio prekės“ → "ukioprekes": names compared without case, accents, spaces or signs. */
export const foldName = (v: string) =>
  v
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

export function parseWaterHistorySheet(
  rows: string[][],
  /** Rows named by a word instead of a flat code (commercial premises): folded name → unit code. */
  names: Record<string, string> = {},
): {
  readings: WaterRow[];
  periods: string[];
  skipped: string[];
  /** Every K.V./Š.V. row: its sheet row number, the unit it went to, the cells left of the marker. */
  trace: Array<{ row: number; code: string | null; cells: string[] }>;
} {
  const DATE_RE = /^(\d{2})\.(\d{1,2})$/;
  const isIki = (c: number) => [0, 1].some((r) => cell(rows, r, c).toUpperCase() === "IKI");

  // Month columns, left to right.
  const found: { col: number; year: number; month: number; raw: string }[] = [];
  const width = Math.max(rows[0]?.length ?? 0, rows[1]?.length ?? 0);
  for (let c = 0; c < width; c++) {
    for (const r of [0, 1]) {
      const raw = cell(rows, r, c);
      const m = raw.match(DATE_RE);
      if (!m) continue;
      const readingCol = isIki(c) ? c : isIki(c - 1) ? c - 1 : -1;
      if (readingCol === -1) continue;
      found.push({ col: readingCol, year: 2000 + Number(m[1]), month: Number(m[2]), raw });
    }
  }
  // "26.10" kept as a number shows as "26.1": the neighbours tell October from January.
  for (let i = 0; i < found.length; i++) {
    const f = found[i];
    if (f.month !== 1 || !/\.1$/.test(f.raw)) continue;
    const prev = found[i - 1];
    const next = found[i + 1];
    const key = (x: { year: number; month: number }) => x.year * 12 + x.month - 1;
    const oct = f.year * 12 + 9;
    if ((prev && key(prev) === oct + 1) || (next && key(next) === oct - 1)) f.month = 10;
  }

  const CODE_RE = /^([A-Za-z]\d)[\s-]*(\d{1,2})$/;
  // Cyrillic look-alikes typed in a Russian layout („С2 41“), invisible characters.
  const CYR: Record<string, string> = { А: "A", В: "B", С: "C", Е: "E", Н: "H", К: "K", М: "M", О: "O", Р: "P", Т: "T", Х: "X", а: "a", с: "c", е: "e", о: "o", р: "p", х: "x" };
  const clean = (v: string) => v.replace(/[\u200b-\u200d\ufeff]/g, "").replace(/[АВСЕНКМОРТХасеорх]/g, (ch) => CYR[ch]).trim();
  const marker = (raw: string) => {
    const l = raw.toUpperCase().replace(/[\s.]/g, "");
    return l === "KV" ? "hot" : l === "ŠV" || l === "SV" ? "cold" : null;
  };
  const byUnit = new Map<string, WaterRow>();
  const skipped = new Set<string>();
  const trace: Array<{ row: number; code: string | null; cells: string[] }> = [];
  // The column that holds the unit codes (J in C, B in D): other cells left of
  // the marker (floor labels like „C2 4“) must not be taken for a unit.
  const perCol = new Map<number, number>();
  for (let r = 2; r < rows.length; r++) {
    const mc = (rows[r] ?? []).slice(0, 20).findIndex((v) => marker(String(v ?? "")));
    for (let c = 0; c < mc; c++) if (CODE_RE.test(clean(cell(rows, r, c)))) perCol.set(c, (perCol.get(c) ?? 0) + 1);
  }
  const codeCol = [...perCol.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? -1;
  let lastMarkerRow = -1;
  let lastWasFirst = false;
  let blockCode: string | null = null;
  for (let r = 2; r < rows.length; r++) {
    let markerCol = -1;
    let kind: "hot" | "cold" | null = null;
    for (let c = 0; c < Math.min(20, rows[r]?.length ?? 0); c++) {
      kind = marker(cell(rows, r, c));
      if (kind) {
        markerCol = c;
        break;
      }
    }
    if (!kind) continue;
    // A unit is a 2-row block; its merged cell holds the code in the block's first row.
    const second: boolean = lastMarkerRow === r - 1 && lastWasFirst;
    lastMarkerRow = r;
    lastWasFirst = !second;
    let code: string | null = null;
    let label = "";
    for (let c = 0; c < markerCol && !code; c++) {
      const v = cell(rows, r, c);
      const m = c === codeCol || codeCol === -1 ? clean(v).match(CODE_RE) : null;
      if (m) code = `${m[1].toUpperCase()}-${m[2].padStart(2, "0")}`;
      else if (v && !label && /\p{L}/u.test(v) && (c === codeCol || codeCol === -1 || !CODE_RE.test(clean(v)))) label = v;
    }
    if (!code) {
      for (let c = 0; c < markerCol && !code; c++) {
        const hit = names[foldName(cell(rows, r, c))];
        if (hit) code = hit;
      }
    }
    if (second) code = code ?? blockCode;
    else blockCode = code;
    trace.push({ row: r + 1, code, cells: Array.from({ length: markerCol + 1 }, (_, c) => cell(rows, r, c)) });
    if (!code) {
      if (!second && label) skipped.add(`${label} (eil. ${r + 1})`);
      continue;
    }
    for (const p of found) {
      const value = toNumber(cell(rows, r, p.col).replace(/ /g, ""));
      if (value === null) continue;
      const key = `${code}|${p.year}|${p.month}`;
      const row = byUnit.get(key) ?? { code, year: p.year, month: p.month, coldWater: null, hotWater: null };
      if (kind === "hot") row.hotWater = value;
      else row.coldWater = value;
      byUnit.set(key, row);
    }
  }
  return {
    readings: [...byUnit.values()],
    periods: found.map((f) => `${f.year}-${String(f.month).padStart(2, "0")}`),
    skipped: [...skipped],
    trace,
  };
}

/** One unit of the Fontanų electricity sheet („C 2021“, „D 2021“, „Komer 21“). */
export type ElectricityHistoryUnit = { code: string; label: string; meter: string | null; twoZone: boolean; row: number };
export type ElectricityHistoryRow = { code: string; year: number; month: number; day: number | null; night: number | null };

/**
 * The Fontanų electricity sheet: row „Projekt | Adres | … | Prietaiso Nr. | Skalė“,
 * each month three columns „IKI | Skirt | Suma“ with the month („26-08“) above
 * IKI. A unit takes two rows: T2 (day) and T4 (night) — without „Skalė“ the
 * first row is the day one. The code „C1 12“ is C1-12; other names are kept
 * (folded) for --name.
 */
export function parseElectricityHistorySheet(rows: string[][]): { units: ElectricityHistoryUnit[]; readings: ElectricityHistoryRow[]; periods: string[] } {
  const clean = (v: unknown) => String(v ?? "").trim();
  const headerAt = rows.findIndex((r) => r.some((c) => clean(c).toUpperCase() === "IKI"));
  if (headerAt < 1) return { units: [], readings: [], periods: [] };
  const header = rows[headerAt].map((c) => clean(c).toLowerCase());
  const projectCol = header.findIndex((c) => c.startsWith("projekt"));
  const meterCol = header.findIndex((c) => c.startsWith("prietaiso") || c.includes("skaitl"));
  const scaleCol = header.findIndex((c) => c.startsWith("skal"));
  if (projectCol === -1) return { units: [], readings: [], periods: [] };
  // Month columns: „IKI“ under a „26-08“ / „2026-08“ label (on its row, at most two columns to the left).
  const months: Array<{ col: number; year: number; month: number }> = [];
  const label = rows[headerAt - 1] ?? [];
  header.forEach((c, col) => {
    if (c !== "iki") return;
    for (let i = col; i >= Math.max(0, col - 2); i--) {
      const m = /^(\d{2}|\d{4})[-./](\d{1,2})$/.exec(clean(label[i]));
      if (m) {
        const y = Number(m[1]);
        months.push({ col, year: y < 100 ? 2000 + y : y, month: Number(m[2]) });
        return;
      }
    }
  });
  const num = (v: unknown): number | null => {
    let s = clean(v).replace(/\s/g, "");
    if (!s) return null;
    if (s.includes(",") && s.includes(".")) s = s.replace(/,/g, "");
    else s = s.replace(",", ".");
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  };
  const codeOf = (raw: string) => {
    const m = /^([A-ZĄČĘĖĮŠŲŪŽ]\d)[\s-]*(\d{1,3})$/i.exec(raw);
    return m ? `${m[1].toUpperCase()}-${m[2]}` : foldName(raw);
  };

  const units: ElectricityHistoryUnit[] = [];
  const readings: ElectricityHistoryRow[] = [];
  for (let r = headerAt + 1; r < rows.length; r++) {
    const raw = clean(rows[r]?.[projectCol]);
    if (!raw) continue;
    // The unit's rows: this one and the following ones without a code (at most two zones).
    const block = [r];
    if (r + 1 < rows.length && !clean(rows[r + 1]?.[projectCol])) block.push(r + 1);
    const scale = (i: number) => clean(rows[i]?.[scaleCol]).toUpperCase();
    const dayRow = block.find((i) => scale(i) === "T2" || scale(i) === "T1") ?? block[0];
    const nightRow = block.find((i) => scale(i) === "T4" || scale(i) === "T3") ?? (block.length > 1 ? block.find((i) => i !== dayRow) : undefined);
    const hasNight = nightRow !== undefined && months.some((m) => num(rows[nightRow]?.[m.col]) !== null);
    const code = codeOf(raw);
    const meter = meterCol === -1 ? null : normalizeMeterNumber(clean(rows[r]?.[meterCol])) || null;
    units.push({ code, label: raw, meter, twoZone: hasNight, row: r + 1 });
    for (const m of months) {
      const day = num(rows[dayRow]?.[m.col]);
      const night = hasNight ? num(rows[nightRow!]?.[m.col]) : null;
      if (day === null && night === null) continue;
      readings.push({ code, year: m.year, month: m.month, day, night });
    }
    r = block[block.length - 1];
  }
  const periods = [...new Set(months.map((m) => `${m.year}-${String(m.month).padStart(2, "0")}`))].sort().reverse();
  return { units, readings, periods };
}
