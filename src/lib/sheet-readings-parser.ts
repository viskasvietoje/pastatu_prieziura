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
