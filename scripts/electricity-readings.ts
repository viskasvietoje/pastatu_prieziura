/**
 * Apartment electricity meter readings worked out from the AA-E / BB-E / CC-E
 * sheets, which hold each month's consumption only. Every meter is taken to
 * read 0 in the start month (2024-10); each month's reading is the running total
 * of the consumption after it.
 *
 *   npm run readings:electricity -- --building "Monopolio Namai" \
 *     --sheet 1uN7slL9H-XJgFn1QFRw0izzkwrPFCNO4_PXxiF4Jxbo [--tabs AA-E,BB-E,CC-E] \
 *     [--start 2024-10] [--apply]
 *
 * Real meter readings already in the system (e.g. from an ESO statement) are
 * never overwritten: they are compared with the calculated ones instead.
 *
 * --eso <PDF>: an ESO „išplėstinė skaičiuotė“ for the last month. Meters did not
 * all start at 0, so each apartment in it gets its whole history shifted so that
 * the month before reads the statement's „Rodmuo nuo“, and the statement month
 * is set to „Rodmuo iki“. Up to that month the sheet and the statement win over
 * what is stored. Apartments not in the statement (contract moved to the owner)
 * keep the sheet's values.
 */
import { readFileSync } from "node:fs";
import { JWT } from "google-auth-library";
import { PrismaClient } from "@prisma/client";
import { normalizeMeterNumber, parseElectricitySheet } from "../src/lib/sheet-readings-parser";
import { meterKey } from "../src/lib/eso-parser";
import { readEsoPdf } from "../src/lib/eso-file";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}
const ym = (k: number) => `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, "0")}`;
const round = (n: number) => Math.round(n * 100) / 100;

async function main() {
  const buildingName = arg("building");
  const sheetArg = arg("sheet");
  const sheetId = sheetArg ? (/\/d\/([\w-]+)/.exec(sheetArg)?.[1] ?? sheetArg.trim()) : undefined;
  const tabs = (arg("tabs") ?? "AA-E,BB-E,CC-E").split(",").map((t) => t.trim()).filter(Boolean);
  const startM = /^(\d{4})-(\d{2})$/.exec(arg("start") ?? "2024-10");
  const apply = process.argv.includes("--apply");
  const esoPath = arg("eso");
  const eso = esoPath ? await readEsoPdf(esoPath) : null;
  const esoMonths = new Set(eso?.entries.map((e) => e.year * 12 + e.month - 1));
  if (eso && esoMonths.size !== 1) {
    console.error("ESO išklotinėje turi būti vieno mėnesio duomenys.");
    process.exit(1);
  }
  const esoKey = eso ? [...esoMonths][0] : null;
  if (!buildingName || !sheetId || !startM) {
    console.error('Naudojimas: --building "<objektas>" --sheet <id arba nuoroda> [--tabs AA-E,BB-E,CC-E] [--start YYYY-MM] [--apply]');
    process.exit(1);
  }
  const startKey = Number(startM[1]) * 12 + Number(startM[2]) - 1;
  const now = new Date();
  const nowKey = now.getFullYear() * 12 + now.getMonth();

  const keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS ?? "/app/secrets/google-service-account.json";
  const key = JSON.parse(readFileSync(keyFile, "utf8")) as { client_email: string; private_key: string };
  const client = new JWT({ email: key.client_email, key: key.private_key, scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"] });

  // meter → month → consumption
  const usage = new Map<string, { project: string; months: Map<number, number> }>();
  for (const tab of tabs) {
    const res = await client.request<{ values?: string[][] }>({
      url: `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(tab)}?valueRenderOption=FORMATTED_VALUE`,
    });
    for (const r of parseElectricitySheet(res.data.values ?? []).readings) {
      const k = r.year * 12 + r.month - 1;
      if (k <= startKey || k > nowKey) continue;
      const u = usage.get(r.meterNumber) ?? { project: r.projectNumber, months: new Map() };
      u.months.set(k, (u.months.get(k) ?? 0) + r.electricity);
      usage.set(r.meterNumber, u);
    }
  }

  // A month nobody used anything in is a column not filled in yet (e.g. "0"
  // before the ESO statement arrives): leave it out.
  const monthTotal = new Map<number, number>();
  for (const u of usage.values()) for (const [k, v] of u.months) monthTotal.set(k, (monthTotal.get(k) ?? 0) + v);
  const emptyMonths = [...monthTotal].filter(([, t]) => t === 0).map(([k]) => k);
  for (const u of usage.values()) for (const k of emptyMonths) u.months.delete(k);
  if (emptyMonths.length) console.log(`Neužpildyti mėnesiai (visur 0) praleidžiami: ${emptyMonths.sort((a, b) => a - b).map(ym).join(", ")}`);

  const prisma = new PrismaClient();
  try {
    const buildings = await prisma.building.findMany({ where: { name: buildingName } });
    if (buildings.length !== 1) {
      console.error(`Rasta ${buildings.length} objektų pavadinimu „${buildingName}“ — reikia lygiai vieno.`);
      process.exit(1);
    }
    const building = buildings[0];
    const units = await prisma.unit.findMany({
      where: { buildingId: building.id },
      select: { id: true, projectNumber: true, objectNumber: true, meterNumber: true },
    });
    // The sheet's meter column: the ESO object number (Objekto nr.) or the meter number.
    const unitByMeter = new Map(
      units.flatMap((u) => [u.objectNumber, u.meterNumber].filter((v): v is string => !!v).map((v) => [normalizeMeterNumber(v), u] as const))
    );
    const existing = await prisma.meterReading.findMany({
      where: { unitId: { in: units.map((u) => u.id) }, electricity: { not: null } },
      select: { unitId: true, year: true, month: true, electricity: true, electricityLegacy: true },
    });
    const real = new Map<string, number>();
    for (const r of existing) {
      const k = r.year * 12 + r.month - 1;
      // With a statement, months up to it are rebuilt from the sheet and the statement.
      if (!r.electricityLegacy && !(esoKey !== null && k <= esoKey)) real.set(`${r.unitId}|${k}`, r.electricity!);
    }

    // Statement lines by apartment.
    const byProject = new Map(units.filter((u) => u.projectNumber).map((u) => [u.projectNumber!.toUpperCase(), u]));
    const byEsoMeter = new Map(
      units.flatMap((u) => [u.objectNumber, u.meterNumber].filter((v): v is string => !!v).map((v) => [meterKey(v), u] as const))
    );
    const esoByUnit = new Map<string, NonNullable<typeof eso>["entries"][number]>();
    for (const e of eso?.entries ?? []) {
      const unit = byEsoMeter.get(meterKey(e.objectNr)) || (e.meterNumber && byEsoMeter.get(meterKey(e.meterNumber))) || (e.projectNumber && byProject.get(e.projectNumber)) || null;
      if (unit) esoByUnit.set(unit.id, e);
    }
    const shifted: string[] = [];
    const usageDiff: string[] = [];
    const notInEso: string[] = [];
    const seriesUnits = new Set<string>();

    type Write = { unitId: string; key: number; value: number };
    const writes: Write[] = [];
    const unknown: string[] = [];
    const compare: Array<{ code: string; month: string; calc: number; real: number }> = [];
    let kept = 0;
    for (const [meter, u] of usage) {
      const unit = unitByMeter.get(meter);
      if (!unit) {
        unknown.push(`${meter} (${u.project})`);
        continue;
      }
      let total = 0;
      const series: Array<{ key: number; value: number }> = [{ key: startKey, value: 0 }];
      for (const k of [...u.months.keys()].sort((a, b) => a - b)) {
        total = round(total + u.months.get(k)!);
        series.push({ key: k, value: total });
      }
      seriesUnits.add(unit.id);
      const code = unit.projectNumber ?? meter;
      const e = esoByUnit.get(unit.id);
      if (e && esoKey !== null) {
        const at = (k: number) => [...series].reverse().find((x) => x.key <= k)?.value ?? 0;
        const offset = round(e.from - at(esoKey - 1));
        if (offset !== 0) {
          for (const x of series) x.value = round(x.value + offset);
          shifted.push(`${code}: pradinis parodymas ${offset}${offset < 0 ? " — NEIGIAMAS, patikrinkite (gal pakeistas skaitliukas?)" : ""}`);
        }
        const calcUsage = round(at(esoKey) - at(esoKey - 1));
        if (calcUsage !== e.difference) usageDiff.push(`${code} ${ym(esoKey)}: lape ${calcUsage} kWh, ESO ${e.difference} kWh`);
        const prev = series.find((x) => x.key === esoKey - 1);
        if (prev) prev.value = e.from;
        else series.push({ key: esoKey - 1, value: e.from });
        const cur = series.find((x) => x.key === esoKey);
        if (cur) cur.value = e.to;
        else series.push({ key: esoKey, value: e.to });
      } else if (eso && u.months.size > 0) {
        notInEso.push(code);
      }
      for (const s of series) {
        const r = real.get(`${unit.id}|${s.key}`);
        if (r !== undefined) {
          kept++;
          compare.push({ code: unit.projectNumber ?? meter, month: ym(s.key), calc: s.value, real: r });
          continue;
        }
        writes.push({ unitId: unit.id, key: s.key, value: s.value });
      }
    }

    // Apartments only in the statement (no sheet history): the statement's two readings.
    for (const [unitId, e] of esoByUnit) {
      if (seriesUnits.has(unitId) || esoKey === null) continue;
      writes.push({ unitId, key: esoKey - 1, value: e.from }, { unitId, key: esoKey, value: e.to });
    }

    console.log(`Skaitliukų lapuose: ${usage.size}, rasta butų: ${usage.size - unknown.length}`);
    if (eso && esoKey !== null) {
      console.log(`\nESO išklotinė ${eso.series ?? ""} už ${ym(esoKey)}: butų ${esoByUnit.size}`);
      console.log(`Pastumta istorija (skaitliukas startavo ne nuo 0) — ${shifted.length}:`);
      for (const x of shifted) console.log(`  ${x}`);
      if (usageDiff.length) {
        console.log(`${ym(esoKey)} suvartojimas nesutampa su ESO — imama ESO (${usageDiff.length}):`);
        for (const x of usageDiff) console.log(`  ${x}`);
      }
      console.log(`Nėra ESO išklotinėje — paliekama pagal lapą (${notInEso.length}): ${notInEso.sort((a, b) => a.localeCompare(b, "lt", { numeric: true })).join(", ")}`);
    }
    console.log(`Parodymų bus įrašyta: ${writes.length} (${ym(startKey)} – 0, toliau suvartojimo suma)`);
    if (unknown.length) console.log(`Nerasti skaitliukai (${unknown.length}): ${unknown.sort().join(", ")}`);
    if (compare.length) {
      const same = compare.filter((c) => Math.abs(c.calc - c.real) < 0.5);
      console.log(`\nSistemoje jau yra tikrų parodymų (nekeičiami): ${kept}; sutampa su apskaičiuotais: ${same.length}`);
      const off = compare.filter((c) => Math.abs(c.calc - c.real) >= 0.5).sort((a, b) => a.code.localeCompare(b.code, "lt", { numeric: true }));
      for (const c of off) console.log(`  ${c.code} ${c.month}: apskaičiuota ${c.calc}, sistemoje ${c.real} (skirtumas ${round(c.real - c.calc)})`);
    }

    // Last calculated reading per apartment, to compare with the latest ESO statement.
    const latest = new Map<string, Write>();
    for (const w of writes) if (!latest.has(w.unitId) || latest.get(w.unitId)!.key < w.key) latest.set(w.unitId, w);
    const lastKey = Math.max(...[...latest.values()].map((w) => w.key));
    console.log(`\nApskaičiuoti parodymai ${ym(lastKey)} pabaigai (palyginkite su ESO sąskaita):`);
    const rows = [...latest.values()]
      .filter((w) => w.key === lastKey)
      .map((w) => ({ code: units.find((u) => u.id === w.unitId)?.projectNumber ?? "?", meter: units.find((u) => u.id === w.unitId)?.meterNumber ?? "", value: w.value }))
      .sort((a, b) => a.code.localeCompare(b.code, "lt", { numeric: true }));
    for (const r of rows) console.log(`  ${r.code.padEnd(8)} ${r.meter.padEnd(12)} ${r.value}`);

    if (!apply) {
      console.log("\nNieko neįrašyta (bandomasis paleidimas). Įrašyti: pridėkite --apply.");
      return;
    }
    for (const w of writes) {
      const year = Math.floor(w.key / 12);
      const month = (w.key % 12) + 1;
      await prisma.meterReading.upsert({
        where: { unitId_year_month: { unitId: w.unitId, year, month } },
        create: { unitId: w.unitId, year, month, electricity: w.value, electricityLegacy: false, status: "SUBMITTED", submittedAt: new Date() },
        update: { electricity: w.value, electricityLegacy: false },
      });
    }
    await prisma.auditLog.create({
      data: {
        organizationId: building.organizationId,
        actorName: "Importo skriptas",
        action: "import.sheets",
        entityType: "building",
        entityId: building.id,
        summary: `${building.name}: butų elektros skaitliukų parodymai apskaičiuoti iš suvartojimo (${tabs.join(", ")}), ${writes.length} įrašų`,
      },
    });
    console.log(`\nĮrašyta: ${writes.length}.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
