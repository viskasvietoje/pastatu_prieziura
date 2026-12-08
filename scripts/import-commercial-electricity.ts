/**
 * Imports the electricity meter readings of commercial premises from the old
 * Fontanų electricity spreadsheet (tab „Komer 21“): one row per meter, a month
 * block per month („26-09“ over the „iki | skirt | suma“ columns).
 *
 *   npm run import:commercial-electricity -- --building "Fontanų Namai" \
 *     --sheet 14xl6XHyd0vg5MVcdOhG6juX_em8Ke3ThKoqglU3ZyDY --tab "Komer 21" \
 *     --map "parduotuve=K-Parduotuvė,kavine/unica:T2=K-Picerija,BEK=K-BEK,kirpykla=K-Kirpykla,UKIO pr=K-Ūkio prekės" \
 *     [--minus K-Picerija=K-BEK] [--from 2025-01] [--overwrite] [--apply] [--json <file>]
 *
 * --map: the sheet's name (column „Projekt“, without case/accents) = the premises
 * in the app; „:T2“ picks the row of that name whose „Skalė“ is T2 (default: the
 * name's first row). --minus: the premises' kWh is its meter less the other's
 * (K-Picerija = kavinės T2 − K-BEK), also for the months entered later.
 *
 * Flats (tab „C 2021“): --flats instead of --map. A flat is a 2-row block with its
 * code („C1 12“) in the first row: the first row is the day tariff (T2), the second
 * the night one (T4); the meter number („Prietaiso Nr.“, SAG…) goes to the flat's
 * „skaitiklio nr.“ when it has none. Flats with two rows get a day/night meter.
 *
 *   npm run import:commercial-electricity -- --building "Fontanų Namai" \
 *     --sheet 14xl6XHyd0vg5MVcdOhG6juX_em8Ke3ThKoqglU3ZyDY --tab "C 2021" --flats [--apply]
 *
 * The „iki“ value (meter reading) is imported. Readings already in the app are
 * kept (a different value is listed) unless --overwrite; an old sheet value of the
 * month's kWh (not a reading) is replaced only with --overwrite. Imported premises
 * get „Elektra sekama“. Without --apply nothing is written.
 */
import { readFileSync } from "node:fs";
import { GoogleAuth } from "google-auth-library";
import { PrismaClient } from "@prisma/client";
import { foldName } from "../src/lib/sheet-readings-parser";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
};
const flag = (name: string) => process.argv.includes(`--${name}`);
const ym = (k: number) => `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, "0")}`;
const cell = (rows: string[][], r: number, c: number) => String(rows[r]?.[c] ?? "").trim();
const num = (raw: string) => {
  if (!raw) return null;
  const n = Number(raw.replace(/[\s ]/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
};
const norm = (k: string) => k.normalize("NFD").replace(/\p{M}/gu, "").trim().toUpperCase().replace(/\s+/g, "-");

async function readTab(sheetId: string, tab: string): Promise<string[][]> {
  const keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS ?? "/app/secrets/google-service-account.json";
  const auth = new GoogleAuth({
    credentials: JSON.parse(readFileSync(keyFile, "utf8")),
    scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
  });
  const client = await auth.getClient();
  const res = await client.request<{ values?: string[][] }>({
    url: `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(`'${tab.replace(/'/g, "''")}'`)}?valueRenderOption=FORMATTED_VALUE`,
  });
  return res.data.values ?? [];
}

type Target = { label: string; scale: string | null; unit: string };

/** Month columns: „26-09“ (or „26.09“) over the „iki“ column. */
function monthColumns(rows: string[][]) {
  const found: { col: number; key: number; raw: string; row: number }[] = [];
  for (let r = 0; r < Math.min(rows.length, 6); r++) {
    for (let c = 0; c < (rows[r]?.length ?? 0); c++) {
      // „26-09“, or the same kept as a date („2026-09-01“).
      const m = /^(?:20)?(\d{2})[-.](\d{1,2})(?:[-.]\d{1,2})?$/.exec(cell(rows, r, c));
      if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) continue;
      // The reading column: „iki“ under the label (or next to it).
      const iki = [c, c + 1, c - 1].find((x) => [r + 1, r + 2].some((rr) => cell(rows, rr, x).toLowerCase() === "iki"));
      if (iki === undefined) continue;
      found.push({ col: iki, key: (2000 + Number(m[1])) * 12 + Number(m[2]) - 1, raw: cell(rows, r, c), row: r });
    }
  }
  found.sort((a, b) => a.col - b.col);
  // A label typed twice („26-10“, „26-10“): the months run in order, so the second is the next one.
  const fixed: string[] = [];
  for (let i = 1; i < found.length; i++) {
    if (found[i].key !== found[i - 1].key) continue;
    const before = found[i - 2];
    const step = before ? Math.sign(found[i - 1].key - before.key) || 1 : 1;
    found[i].key = found[i - 1].key + step;
    fixed.push(`${found[i].raw} (stulp. ${found[i].col + 1}) → ${ym(found[i].key)}`);
  }
  return { months: found, fixed };
}

async function main() {
  const buildingName = arg("building");
  const sheetId = arg("sheet");
  const json = arg("json");
  const tab = arg("tab") ?? "Komer 21";
  const apply = flag("apply");
  const overwrite = flag("overwrite");
  const fromM = /^(\d{4})-(\d{2})$/.exec(arg("from") ?? "2025-01");
  const targets: Target[] = (arg("map") ?? "")
    .split(",")
    .map((p) => p.split("=").map((x) => x.trim()))
    .filter((p) => p.length === 2 && p[0] && p[1])
    .map(([left, unit]) => {
      const [label, scale] = left.split(":");
      return { label: foldName(label), scale: scale ? foldName(scale) : null, unit };
    });
  const flats = flag("flats");
  if (!buildingName || (!sheetId && !json) || !fromM || (!targets.length && !flats)) {
    console.error('Naudojimas: --building "<objektas>" --sheet <id> [--tab "Komer 21"] --map "kirpykla=K-Kirpykla,kavine/unica:T2=K-Picerija" [--minus K-Picerija=K-BEK] [--from 2025-01] [--overwrite] [--apply]');
    process.exit(1);
  }
  const fromKey = Number(fromM[1]) * 12 + Number(fromM[2]) - 1;
  const now = new Date();
  const currentKey = now.getFullYear() * 12 + now.getMonth();

  const rows: string[][] = json ? JSON.parse(readFileSync(json, "utf8")) : await readTab(sheetId!, tab);
  const { months, fixed } = monthColumns(rows);
  if (!months.length) throw new Error("Lape nerasta mėnesių („26-09“ virš „iki“).");
  console.log(`Lapas „${tab}“: ${months.length} mėn. (${ym(Math.min(...months.map((m) => m.key)))} … ${ym(Math.max(...months.map((m) => m.key)))})`);
  if (fixed.length) console.log(`Pasikartojęs mėnuo pataisytas: ${fixed.join(", ")}`);
  const firstData = Math.max(...months.map((m) => m.row)) + 2;
  const firstMonthCol = Math.min(...months.map((m) => m.col));

  // Name blocks: a name in the „Projekt“ column and the rows under it until the next name.
  const blocks = new Map<string, { row: number; scale: string }[]>();
  let current: string | null = null;
  let nameCol = -1;
  for (let r = firstData; r < rows.length; r++) {
    let name: string | null = null;
    for (let c = 0; c < firstMonthCol; c++) {
      const f = foldName(cell(rows, r, c));
      if (f && targets.some((t) => t.label === f)) {
        name = f;
        nameCol = c;
        break;
      }
    }
    if (name) current = name;
    else if (nameCol !== -1 && cell(rows, r, nameCol)) current = null; // another name: not ours
    if (!current) continue;
    // The „Skalė“ cell: a short label like „T2“ or „Q+TS“ left of the months.
    let scale = "";
    for (let c = firstMonthCol - 1; c > nameCol; c--) {
      const v = cell(rows, r, c);
      if (v && /^[A-Za-z][A-Za-z0-9+]{0,5}$/.test(v)) {
        scale = foldName(v);
        break;
      }
    }
    blocks.set(current, [...(blocks.get(current) ?? []), { row: r, scale }]);
  }

  const prisma = new PrismaClient();
  try {
    const buildings = await prisma.building.findMany({ where: { name: buildingName } });
    if (buildings.length !== 1) throw new Error(`Rasta ${buildings.length} objektų pavadinimu „${buildingName}“ — reikia lygiai vieno.`);
    const building = buildings[0];
    const units = await prisma.unit.findMany({ where: { buildingId: building.id }, select: { id: true, number: true, projectNumber: true } });
    const unitBy = new Map<string, string>();
    for (const u of units) for (const k of [u.projectNumber, u.number]) if (k) unitBy.set(norm(k), u.id);

    type Row = { unitId: string; unit: string; key: number; value: number; night?: number | null };
    const found: Row[] = [];
    const twoZone = new Set<string>();
    const meterNumbers: { unitId: string; unit: string; meter: string }[] = [];
    if (flats) {
      // Flat blocks: the code in the first row, the night tariff in the row under it.
      const CODE_RE = /^([A-Za-z]\d)[\s-]*(\d{1,2})$/;
      const METER_RE = /^[A-Z]{2,5}\d{6,}$/;
      const inMonths = months.filter((m) => m.key >= fromKey && m.key <= currentKey);
      const hasValues = (r: number) => months.some((m) => num(cell(rows, r, m.col)) !== null);
      const missing: string[] = [];
      for (let r = firstData; r < rows.length; r++) {
        let code: string | null = null;
        let meter: string | null = null;
        for (let c = 0; c < firstMonthCol; c++) {
          const v = cell(rows, r, c).replace(/\s+/g, " ");
          const m = CODE_RE.exec(v);
          if (m && !code) code = `${m[1].toUpperCase()}-${m[2].padStart(2, "0")}`;
          if (METER_RE.test(v.replace(/\s/g, ""))) meter = v.replace(/\s/g, "");
        }
        if (!code) continue;
        const unitId = unitBy.get(norm(code));
        if (!unitId) {
          missing.push(code);
          continue;
        }
        // The next row is this flat's night tariff unless it starts another flat.
        const next = r + 1;
        const nextHasCode = Array.from({ length: firstMonthCol }, (_, c) => cell(rows, next, c)).some((v) => CODE_RE.test(v.replace(/\s+/g, " ")));
        const night = next < rows.length && hasValues(next) && !nextHasCode ? next : -1;
        if (night !== -1) twoZone.add(unitId);
        if (meter) meterNumbers.push({ unitId, unit: code, meter });
        const vals = inMonths
          .map((m) => ({ key: m.key, value: num(cell(rows, r, m.col)), night: night === -1 ? null : num(cell(rows, night, m.col)) }))
          .filter((v): v is { key: number; value: number; night: number | null } => v.value !== null);
        console.log(
          `${code} ← lapo eil. ${r + 1}${night !== -1 ? ` (naktinis — eil. ${night + 1})` : ""}${meter ? `, skaitliukas ${meter}` : ""}: ${vals.length} mėn.${
            vals.length ? ` (${vals.slice(-2).map((v) => `${ym(v.key)} ${v.value}${v.night !== null ? `/${v.night}` : ""}`).join(", ")})` : ""
          }`
        );
        for (const v of vals) found.push({ unitId, unit: code, ...v });
        if (night !== -1) r = night;
      }
      if (missing.length) console.log(`Nerasti objekte butai (${missing.length}): ${missing.join(", ")}`);
    }
    for (const t of targets) {
      const unitId = unitBy.get(norm(t.unit));
      if (!unitId) throw new Error(`--map: patalpa ${t.unit} nerasta.`);
      const block = blocks.get(t.label);
      const row = block && (t.scale ? block.find((b) => b.scale === t.scale) : block[0]);
      if (!row) {
        console.log(`${t.unit}: lape nerasta eilutė „${t.label}${t.scale ? `:${t.scale}` : ""}“${block ? ` (skalės: ${block.map((b) => b.scale || "—").join(", ")})` : ""}`);
        continue;
      }
      const vals = months
        .filter((m) => m.key >= fromKey && m.key <= currentKey)
        .map((m) => ({ key: m.key, value: num(cell(rows, row.row, m.col)) }))
        .filter((v): v is { key: number; value: number } => v.value !== null);
      console.log(`${t.unit} ← lapo eil. ${row.row + 1}: ${vals.length} mėn.${vals.length ? ` (${vals.slice(-3).map((v) => `${ym(v.key)} ${v.value}`).join(", ")})` : ""}`);
      for (const v of vals) found.push({ unitId, unit: t.unit, ...v });
    }

    const existing = new Map(
      (
        await prisma.meterReading.findMany({
          where: { unitId: { in: [...new Set(found.map((f) => f.unitId))] } },
          select: { unitId: true, year: true, month: true, electricity: true, electricityLegacy: true, electricityNight: true },
        })
      ).map((e) => [`${e.unitId}|${e.year * 12 + e.month - 1}`, e])
    );
    let same = 0;
    const conflicts: string[] = [];
    const writes: { row: Row; create: boolean }[] = [];
    for (const f of found) {
      const e = existing.get(`${f.unitId}|${f.key}`);
      const nightSame = f.night == null || e?.electricityNight === f.night;
      if (!e || (e.electricity === null && (f.night == null || e.electricityNight === null))) {
        writes.push({ row: f, create: !e });
        continue;
      }
      if (e.electricity === f.value && !e.electricityLegacy && nightSame) {
        same++;
        continue;
      }
      if (e.electricity === f.value && !e.electricityLegacy && e.electricityNight === null) {
        writes.push({ row: f, create: false }); // only the night reading is new
        continue;
      }
      conflicts.push(
        `${f.unit} ${ym(f.key)}: sistemoje ${e.electricity ?? "—"}${e.electricityNight !== null ? `/${e.electricityNight}` : ""}${
          e.electricityLegacy ? " (mėnesio kWh iš seno lapo)" : ""
        }, lape ${f.value}${f.night != null ? `/${f.night}` : ""}`
      );
      if (overwrite) writes.push({ row: f, create: false });
    }

    const minus = (arg("minus") ?? "")
      .split(",")
      .map((p) => p.split("=").map((x) => x.trim()))
      .filter((p) => p.length === 2 && p[0] && p[1]);
    for (const [who, other] of minus) {
      const a = unitBy.get(norm(who));
      const b = unitBy.get(norm(other));
      if (!a || !b) throw new Error(`--minus: patalpa ${!a ? who : other} nerasta.`);
      console.log(`${who}: elektra = savo skaitliukas − ${other}.`);
    }

    const meterOf = new Map(
      (await prisma.unit.findMany({ where: { id: { in: meterNumbers.map((m) => m.unitId) } }, select: { id: true, meterNumber: true } })).map((u) => [u.id, u.meterNumber])
    );
    const meterWrites = meterNumbers.filter((m) => {
      const now = meterOf.get(m.unitId);
      if (!now) return true;
      if (now !== m.meter) console.log(`${m.unit}: skaitliuko nr. sistemoje ${now}, lape ${m.meter} — ${overwrite ? "perrašoma" : "paliekama (perrašyti: --overwrite)"}`);
      return now !== m.meter && overwrite;
    });
    if (flats) console.log(`Skaitliukų nr.: įrašoma ${meterWrites.length}, dviejų tarifų butų: ${twoZone.size}`);
    console.log(`Nauji / papildyti rodmenys: ${writes.length}, jau tokie pat: ${same}`);
    if (conflicts.length) {
      console.log(`Skiriasi nuo sistemos (${conflicts.length})${overwrite ? " — perrašoma" : " — paliekama (perrašyti: --overwrite)"}:`);
      for (const c of conflicts.slice(0, 40)) console.log(`  ${c}`);
      if (conflicts.length > 40) console.log(`  … ir dar ${conflicts.length - 40}`);
    }
    if (!apply) {
      console.log("\nNieko neįrašyta (bandomasis paleidimas). Įrašyti: pridėkite --apply.");
      return;
    }
    await prisma.$transaction([
      ...writes.map(({ row: w, create }) => {
        const year = Math.floor(w.key / 12);
        const month = (w.key % 12) + 1;
        return create
          ? prisma.meterReading.create({
              data: {
                unitId: w.unitId, year, month, electricity: w.value, electricityLegacy: false,
                ...(w.night != null ? { electricityNight: w.night } : {}),
                status: "SUBMITTED", submittedAt: new Date(),
              },
            })
          : prisma.meterReading.update({
              where: { unitId_year_month: { unitId: w.unitId, year, month } },
              data: { electricity: w.value, electricityLegacy: false, ...(w.night != null ? { electricityNight: w.night } : {}) },
            });
      }),
      ...meterWrites.map((m) => prisma.unit.update({ where: { id: m.unitId }, data: { meterNumber: m.meter } })),
      prisma.unit.updateMany({ where: { id: { in: [...twoZone] } }, data: { electricityTwoZone: true } }),
      prisma.unit.updateMany({ where: { id: { in: [...new Set(found.map((f) => f.unitId))] } }, data: { trackElectricity: true } }),
      ...minus.map(([who, other]) =>
        prisma.unit.update({ where: { id: unitBy.get(norm(who))! }, data: { electricityMinusUnitId: unitBy.get(norm(other))! } })
      ),
    ]);
    await prisma.auditLog.create({
      data: {
        organizationId: building.organizationId,
        actorName: "Importo skriptas",
        action: "import.electricity",
        entityType: "building",
        entityId: building.id,
        summary: `${flats ? "Butų" : "Komercinių patalpų"} elektros rodmenys iš „${tab}“ į „${building.name}“: ${writes.length}`,
        details: { sheetId: sheetId ?? null, tab, written: writes.length, conflicts: conflicts.length, overwrite },
      },
    });
    console.log(`\nĮrašyta: ${writes.length}.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
