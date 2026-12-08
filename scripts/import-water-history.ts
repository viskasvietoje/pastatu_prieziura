/**
 * Imports cold/hot water meter readings of one korpusas from the old Fontanų
 * water spreadsheet (tab „Senas Rimo failas …“, see parseWaterHistorySheet).
 *
 *   npm run import:water -- --building "Fontanų Namai" \
 *     --sheet 1Reg5tBmPi9ZzyKj-W7oq147aPcYtIBHkEbWisXlx2vc [--tab "Senas Rimo Failas  2021 - 2024"] \
 *     [--from 2025-01] [--overwrite] [--apply] [--unit C2-41,E4-03]
 *     [--alias D3-42=D3-41] [--extra-meters D2-32=D2-31]
 *     [--name "Kirpykla=K-Kirpykla,Pica+bek=K-Picerija"] [--readings-only "Biliardas=K-Biliardas"]
 *     [--share "K-BEK=K-Picerija:25"]
 *
 * --name: commercial premises named by a word in the sheet („Kirpykla“), matched
 * without case/accents. --readings-only: the same, and the premises are created if
 * missing as readings only (no invoice; shown in Rodmenys). --share: K-BEK has no
 * meter of its own and gets 25 % of K-Picerija's water (K-Picerija the rest).
 *
 * --alias: the sheet's unit is another unit in the app (merged flat, its meters
 * belong to D3-41). --extra-meters: a merged flat whose second set of meters is
 * kept as „D2-32 skaitliukai“ of D2-31 (created if missing; not a flat of its own,
 * its water is billed on D2-31's invoice).
 *
 * Without --apply nothing is written. Readings already in the app are kept
 * (a different value is listed) unless --overwrite. Months after the current
 * one are never imported. Offline test: --json <file with the tab's values>.
 * Run again without --apply to check: everything equal shows as „jau tokie pat“,
 * differences are listed. --unit C2-41 prints that unit's months side by side.
 *
 * Auth: a Google service account the sheet is shared with. Key file path from
 * GOOGLE_APPLICATION_CREDENTIALS (default /app/secrets/google-service-account.json).
 */
import { readFileSync } from "node:fs";
import { GoogleAuth } from "google-auth-library";
import { PrismaClient } from "@prisma/client";
import { foldName, parseWaterHistorySheet } from "../src/lib/sheet-readings-parser";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
};
const flag = (name: string) => process.argv.includes(`--${name}`);
const ym = (k: number) => `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, "0")}`;

async function readTab(sheetId: string, tabArg: string | undefined): Promise<{ tab: string; values: string[][] }> {
  const keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS ?? "/app/secrets/google-service-account.json";
  const auth = new GoogleAuth({
    credentials: JSON.parse(readFileSync(keyFile, "utf8")),
    scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
  });
  const client = await auth.getClient();
  let tab = tabArg;
  if (!tab) {
    const meta = await client.request<{ sheets: { properties: { title: string } }[] }>({
      url: `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}?fields=sheets.properties.title`,
    });
    const titles = meta.data.sheets.map((s) => s.properties.title);
    const old = titles.filter((t) => /senas\s+rimo/i.test(t));
    if (old.length !== 1) throw new Error(`Nurodykite --tab. Lapai: ${titles.join(" | ")}`);
    tab = old[0];
  }
  const res = await client.request<{ values?: string[][] }>({
    url: `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(`'${tab.replace(/'/g, "''")}'`)}?valueRenderOption=FORMATTED_VALUE`,
  });
  return { tab, values: res.data.values ?? [] };
}

async function main() {
  const buildingName = arg("building");
  const sheetId = arg("sheet");
  const json = arg("json");
  const apply = flag("apply");
  const overwrite = flag("overwrite");
  const fromM = /^(\d{4})-(\d{2})$/.exec(arg("from") ?? "2025-01");
  if (!buildingName || (!sheetId && !json) || !fromM) {
    console.error('Naudojimas: --building "<objektas>" --sheet <spreadsheetId> [--tab "<lapas>"] [--from 2025-01] [--overwrite] [--apply]');
    process.exit(1);
  }
  const fromKey = Number(fromM[1]) * 12 + Number(fromM[2]) - 1;
  const now = new Date();
  const currentKey = now.getFullYear() * 12 + now.getMonth();

  const { tab, values } = json ? { tab: json, values: JSON.parse(readFileSync(json, "utf8")) as string[][] } : await readTab(sheetId!, arg("tab"));
  const norm = (k: string) => k.normalize("NFD").replace(/\p{M}/gu, "").trim().toUpperCase().replace(/\s+/g, "-");
  const rawPairs = (name: string) =>
    (arg(name) ?? "")
      .split(",")
      .map((p) => p.split("=").map((x) => x.trim()))
      .filter((p): p is [string, string] => p.length === 2 && !!p[0] && !!p[1]);
  const named = [...rawPairs("name"), ...rawPairs("readings-only")];
  const parsed = parseWaterHistorySheet(values, Object.fromEntries(named.map(([label, unit]) => [foldName(label), norm(unit)])));
  console.log(`Lapas „${tab}“: ${parsed.periods.length} mėnesiai (${parsed.periods.at(-1) ?? "—"} … ${parsed.periods[0] ?? "—"})`);
  if (parsed.skipped.length) console.log(`Praleista (ne butai): ${parsed.skipped.join(", ")}`);

  const prisma = new PrismaClient();
  try {
    const buildings = await prisma.building.findMany({ where: { name: buildingName } });
    if (buildings.length !== 1) throw new Error(`Rasta ${buildings.length} objektų pavadinimu „${buildingName}“ — reikia lygiai vieno.`);
    const building = buildings[0];
    const units = await prisma.unit.findMany({ where: { buildingId: building.id }, select: { id: true, number: true, projectNumber: true } });
    const pairs = (name: string) =>
      (arg(name) ?? "")
        .split(",")
        .map((p) => p.split("=").map(norm))
        .filter((p): p is [string, string] => p.length === 2 && !!p[0] && !!p[1]);
    const unitBy = new Map<string, string>();
    const index = () => {
      for (const u of units) for (const k of [u.projectNumber, u.number]) if (k) unitBy.set(norm(k), u.id);
    };
    index();

    // Extra meters of a merged flat: a meter-only unit attached to the flat.
    for (const [code, main] of pairs("extra-meters")) {
      const mainId = unitBy.get(main);
      if (!mainId) throw new Error(`--extra-meters: butas ${main} nerastas.`);
      const id = unitBy.get(code);
      const current = id ? await prisma.unit.findUnique({ where: { id }, select: { meterOfUnitId: true } }) : null;
      if (current?.meterOfUnitId === mainId) {
        console.log(`${code}: jau ${main} skaitliukai.`);
        continue;
      }
      console.log(`${code}: ${id ? "bus pažymėti" : "bus sukurti"} kaip ${main} skaitliukai (vanduo skaičiuojamas ${main} sąskaitoje).`);
      if (!apply) {
        if (!id) unitBy.set(code, `new:${code}`);
        continue;
      }
      if (id) {
        await prisma.unit.update({ where: { id }, data: { meterOfUnitId: mainId, issueInvoice: false } });
      } else {
        const m = units.find((u) => u.id === mainId)!;
        const mainUnit = await prisma.unit.findUniqueOrThrow({ where: { id: m.id }, select: { floor: true } });
        const created = await prisma.unit.create({
          data: { buildingId: building.id, number: code, projectNumber: code, floor: mainUnit.floor, area: 0, issueInvoice: false, trackElectricity: false, meterOfUnitId: mainId },
          select: { id: true, number: true, projectNumber: true },
        });
        units.push(created);
        unitBy.set(code, created.id);
      }
    }
    // Premises kept for readings only (no invoice), created if missing.
    for (const [, target] of rawPairs("readings-only")) {
      const code = norm(target);
      if (unitBy.has(code)) continue;
      console.log(`${target}: bus sukurta patalpa tik rodmenims (sąskaita nerašoma).`);
      if (!apply) {
        unitBy.set(code, `new:${code}`);
        continue;
      }
      const created = await prisma.unit.create({
        data: { buildingId: building.id, number: target, projectNumber: target, floor: 1, area: 0, type: "COMMERCIAL", issueInvoice: false, trackElectricity: false },
        select: { id: true, number: true, projectNumber: true },
      });
      units.push(created);
      unitBy.set(code, created.id);
    }
    for (const [label, target] of named) {
      if (!unitBy.has(norm(target))) throw new Error(`--name: patalpa ${target} nerasta.`);
      const hits = parsed.trace.filter((t) => t.code === norm(target)).length;
      console.log(`„${label}“ lape → ${target}${hits ? "" : " (LAPE NERASTA)"}`);
    }
    // A unit without its own water meter: a share of another one's.
    for (const p of (arg("share") ?? "").split(",").map((x) => x.trim()).filter(Boolean)) {
      const m = /^(.+)=(.+):(\d{1,2})$/.exec(p);
      if (!m) throw new Error(`--share: „${p}“ — pvz. K-BEK=K-Picerija:25`);
      const who = unitBy.get(norm(m[1]));
      const of = unitBy.get(norm(m[2]));
      if (!who || !of) throw new Error(`--share: patalpa ${!who ? m[1] : m[2]} nerasta.`);
      console.log(`${m[1].trim()}: vanduo ${m[3]} % iš ${m[2].trim()} skaitliuko, ${m[2].trim()} — ${100 - Number(m[3])} %.`);
      if (apply) await prisma.unit.update({ where: { id: who }, data: { waterShareOfUnitId: of, waterSharePercent: Number(m[3]) } });
    }
    // The sheet's unit is another one in the app.
    for (const [code, target] of pairs("alias")) {
      const id = unitBy.get(target);
      if (!id) throw new Error(`--alias: butas ${target} nerastas.`);
      unitBy.set(code, id);
      console.log(`${code} lape → ${target} sistemoje.`);
    }

    // With --alias D3-42=D3-41 the flat's readings come from D3-42's meters only.
    const aliasTargets = new Set(pairs("alias").map(([, target]) => target));
    const dropped = parsed.readings.filter((r) => aliasTargets.has(r.code) && (r.coldWater !== null || r.hotWater !== null)).length;
    if (dropped) console.log(`Praleisti lapo ${[...aliasTargets].join(", ")} eilučių rodmenys (${dropped} mėn.): naudojami sujungto buto skaitliukai.`);
    const rows = parsed.readings.filter((r) => {
      const k = r.year * 12 + r.month - 1;
      return k >= fromKey && k <= currentKey && !aliasTargets.has(r.code);
    });
    const unknown = new Set<string>();
    const existing = new Map(
      (
        await prisma.meterReading.findMany({
          where: { unitId: { in: units.map((u) => u.id) } },
          select: { unitId: true, year: true, month: true, coldWater: true, hotWater: true },
        })
      ).map((e) => [`${e.unitId}|${e.year}|${e.month}`, e])
    );

    let created = 0;
    let filled = 0;
    let same = 0;
    const conflicts: string[] = [];
    const writes: { unitId: string; year: number; month: number; data: { coldWater?: number; hotWater?: number }; create: boolean }[] = [];
    let minKey = Infinity;
    let maxKey = -Infinity;
    for (const r of rows) {
      const unitId = unitBy.get(r.code);
      if (!unitId) {
        unknown.add(r.code);
        continue;
      }
      const k = r.year * 12 + r.month - 1;
      minKey = Math.min(minKey, k);
      maxKey = Math.max(maxKey, k);
      const e = existing.get(`${unitId}|${r.year}|${r.month}`);
      const data: { coldWater?: number; hotWater?: number } = {};
      for (const f of ["coldWater", "hotWater"] as const) {
        const v = r[f];
        if (v === null) continue;
        const old = e?.[f] ?? null;
        if (old === null) data[f] = v;
        else if (old === v) same++;
        else {
          conflicts.push(`${r.code} ${ym(k)} ${f === "coldWater" ? "šaltas" : "karštas"}: sistemoje ${old}, lape ${v}`);
          if (overwrite) data[f] = v;
        }
      }
      if (!Object.keys(data).length) continue;
      if (e) filled++;
      else created++;
      writes.push({ unitId, year: r.year, month: r.month, data, create: !e });
    }

    const wanted = (arg("unit") ?? "")
      .split(",")
      .map((u) => u.trim().toUpperCase().replace(/\s+/g, "-"))
      .filter(Boolean);
    const colName = (i: number) => String.fromCharCode(65 + i);
    const squash = (v: string) => v.toUpperCase().replace(/[^A-Z0-9А-Я]/g, "");
    for (const one of wanted) {
      const id = unitBy.get(one);
      // With --alias the flat's rows come under the other code (D3-42 → D3-41).
      const sameUnit = (code: string | null) => code === one || (!!id && !!code && unitBy.get(code) === id);
      const mine = rows.filter((r) => sameUnit(r.code)).sort((a, b) => a.year * 12 + a.month - (b.year * 12 + b.month));
      console.log(`\n${one}: ${id ? "sistemoje yra" : "SISTEMOJE NERASTAS"}, lape ${mine.length} mėn.`);
      // Which sheet rows went to this unit, and rows that look like it but went elsewhere.
      const look = squash(one);
      const hits = parsed.trace.filter((t) => sameUnit(t.code) || t.cells.some((c) => squash(c).includes(look)));
      for (const t of hits) {
        const cells = t.cells.map((c, i) => (c ? `${colName(i)}=${JSON.stringify(c)}` : "")).filter(Boolean).join(" ");
        console.log(`  lapo eil. ${t.row} → ${t.code ?? "neatpažinta"}: ${cells}`);
      }
      if (!hits.length) console.log("  lape nerasta eilutės su šiuo kodu");
      if (mine.length) console.log("  mėnuo     | lape šaltas / karštas | sistemoje šaltas / karštas");
      for (const r of mine) {
        const e = id ? existing.get(`${id}|${r.year}|${r.month}`) : undefined;
        console.log(`  ${ym(r.year * 12 + r.month - 1)}   | ${String(r.coldWater ?? "—").padStart(7)} / ${String(r.hotWater ?? "—").padEnd(7)}     | ${String(e?.coldWater ?? "—").padStart(7)} / ${e?.hotWater ?? "—"}`);
      }
    }
    if (wanted.length) console.log("");
    console.log(`Butų: ${new Set(rows.map((r) => r.code)).size}, laikotarpis ${Number.isFinite(minKey) ? `${ym(minKey)} – ${ym(maxKey)}` : "—"}`);
    console.log(`Nauji mėnesio įrašai: ${created}, papildyti esami: ${filled}, jau tokie pat: ${same} reikšmių`);
    if (unknown.size) console.log(`Nerasti objekte butai (${unknown.size}): ${[...unknown].sort().join(", ")}`);
    if (conflicts.length) {
      console.log(`Skiriasi nuo įvestų sistemoje (${conflicts.length})${overwrite ? " — perrašoma" : " — paliekama kaip sistemoje (perrašyti: --overwrite)"}:`);
      for (const c of conflicts.slice(0, 40)) console.log(`  ${c}`);
      if (conflicts.length > 40) console.log(`  … ir dar ${conflicts.length - 40}`);
    }
    if (!apply) {
      console.log("\nNieko neįrašyta (bandomasis paleidimas). Įrašyti: pridėkite --apply.");
      return;
    }
    await prisma.$transaction(
      writes.map((w) =>
        w.create
          ? prisma.meterReading.create({
              data: { unitId: w.unitId, year: w.year, month: w.month, ...w.data, status: "SUBMITTED", submittedAt: new Date() },
            })
          : prisma.meterReading.update({ where: { unitId_year_month: { unitId: w.unitId, year: w.year, month: w.month } }, data: w.data })
      )
    );
    await prisma.auditLog.create({
      data: {
        organizationId: building.organizationId,
        actorName: "Importo skriptas",
        action: "import.water",
        entityType: "building",
        entityId: building.id,
        summary: `Vandens rodmenys iš „${tab}“ į „${building.name}“: naujų ${created}, papildyta ${filled}${Number.isFinite(minKey) ? `, ${ym(minKey)} – ${ym(maxKey)}` : ""}`,
        details: { sheetId: sheetId ?? null, tab, created, filled, conflicts: conflicts.length, overwrite },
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
