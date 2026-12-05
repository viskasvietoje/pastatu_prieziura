/**
 * Stairwell and parking electricity meters from the „Elektra“ sheet. The sheet
 * holds each month's consumption only; the meters started at 0 in the start
 * month (2024-10), so each month's reading is the running total from the next
 * month on.
 *
 *   npm run import:common-meters -- --building "Monopolio Namai" \
 *     --sheet 1uN7slL9H-XJgFn1QFRw0izzkwrPFCNO4_PXxiF4Jxbo [--tab Elektra] [--start 2024-10] \
 *     [--total-area 4320] [--apply]
 *
 * --eso <PDF>: an ESO „išplėstinė skaičiuotė“. The meters did not start at 0:
 * each one's history is shifted so that the month before the statement reads
 * its „Rodmuo nuo“, and the statement month is set to „Rodmuo iki“.
 *
 * Meters (created when missing): A laiptinė, B laiptinė, C laiptinė — rows under
 * „Laiptine, kWt“ (B column AA, BB, CC) — and Parkingas („Parking, kWt“).
 */
import { readFileSync } from "node:fs";
import { JWT } from "google-auth-library";
import { PrismaClient } from "@prisma/client";
import { readEsoPdf } from "../src/lib/eso-file";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}
const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/\s+/g, "");
const ym = (k: number) => `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, "0")}`;
const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  const s = String(v ?? "").replace(/\s/g, "").replace(",", ".");
  return s !== "" && Number.isFinite(Number(s)) ? Number(s) : null;
};

const METERS = [
  { name: "A laiptinė", section: "AA", eso: "12291557", sortOrder: 1 },
  { name: "B laiptinė", section: "BB", eso: "12291558", sortOrder: 2 },
  { name: "C laiptinė", section: "CC", eso: "12291559", sortOrder: 3 },
  { name: "Parkingas", section: null, eso: "12291601", sortOrder: 4 },
];

async function main() {
  const buildingName = arg("building");
  const sheetArg = arg("sheet");
  const sheetId = sheetArg ? (/\/d\/([\w-]+)/.exec(sheetArg)?.[1] ?? sheetArg.trim()) : undefined;
  const tab = arg("tab") ?? "Elektra";
  const startM = /^(\d{4})-(\d{2})$/.exec(arg("start") ?? "2024-10");
  const area = arg("total-area") ? Number(arg("total-area")!.replace(",", ".")) : null;
  const apply = process.argv.includes("--apply");
  if (!buildingName || !sheetId || !startM || (area !== null && !(area > 0))) {
    console.error('Naudojimas: --building "<objektas>" --sheet <id arba nuoroda> [--tab Elektra] [--start YYYY-MM] [--total-area m2] [--apply]');
    process.exit(1);
  }
  const startKey = Number(startM[1]) * 12 + Number(startM[2]) - 1;
  const esoPath = arg("eso");
  const eso = esoPath ? await readEsoPdf(esoPath) : null;

  const keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS ?? "/app/secrets/google-service-account.json";
  const key = JSON.parse(readFileSync(keyFile, "utf8")) as { client_email: string; private_key: string };
  const client = new JWT({ email: key.client_email, key: key.private_key, scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"] });
  const get = async (render: string) =>
    (
      await client.request<{ values?: unknown[][] }>({
        url: `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(`'${tab}'!A1:ZZ40`)}?valueRenderOption=${render}`,
      })
    ).data.values ?? [];
  const [shown, raw] = await Promise.all([get("FORMATTED_VALUE"), get("UNFORMATTED_VALUE")]);

  const stairs = shown.findIndex((r) => norm(r[0]).startsWith("laiptine"));
  const parking = shown.findIndex((r) => norm(r[0]).startsWith("parking"));
  if (stairs === -1 || parking === -1) throw new Error(`Lape „${tab}“ nerastos eilutės „Laiptine, kWt“ / „Parking, kWt“.`);
  const rowFor = (m: (typeof METERS)[number]) => {
    if (!m.section) return parking;
    const i = [stairs, stairs + 1, stairs + 2].find((r) => norm(shown[r]?.[1]) === norm(m.section));
    if (i === undefined) throw new Error(`Po „Laiptine, kWt“ nerasta ${m.section} eilutė (B stulpelis).`);
    return i;
  };

  // Month columns from the header row ("YY-MM").
  const columns: Array<{ c: number; key: number }> = [];
  (shown[0] ?? []).forEach((h, c) => {
    const m = /^(\d{2})-(\d{2})$/.exec(String(h ?? "").trim());
    if (m) columns.push({ c, key: (2000 + Number(m[1])) * 12 + Number(m[2]) - 1 });
  });

  const plan = METERS.map((m) => {
    const row = raw[rowFor(m)] ?? [];
    const readings: Array<{ key: number; value: number; used: number | null }> = [{ key: startKey, value: 0, used: null }];
    let total = 0;
    const skipped: string[] = [];
    for (const { c, key } of columns.sort((a, b) => a.key - b.key)) {
      const used = num(row[c]);
      if (key === startKey && used) skipped.push(`${ym(key)}: ${used} kWh (pradžios mėnuo, neįskaičiuota)`);
      if (key <= startKey || used === null) continue;
      total += used;
      readings.push({ key, value: total, used });
    }
    const e = eso?.entries.find((x) => x.objectNr === m.eso);
    if (e) {
      const k = e.year * 12 + e.month - 1;
      const at = (key: number) => [...readings].reverse().find((r) => r.key <= key)?.value ?? 0;
      const offset = Math.round((e.from - at(k - 1)) * 100) / 100;
      if (offset !== 0) {
        for (const r of readings) r.value = Math.round((r.value + offset) * 100) / 100;
        skipped.push(`pradinis parodymas ${offset} (pagal ESO ${ym(k)} „Rodmuo nuo“ ${e.from})`);
      }
      const used = Math.round((at(k) - at(k - 1)) * 100) / 100;
      if (used !== e.difference) skipped.push(`${ym(k)}: lape ${used} kWh, ESO ${e.difference} kWh — imama ESO`);
      for (const [key, value] of [[k - 1, e.from], [k, e.to]] as const) {
        const r = readings.find((x) => x.key === key);
        if (r) r.value = value;
        else readings.push({ key, value, used: null });
      }
      readings.sort((a, b) => a.key - b.key);
    } else if (eso) {
      skipped.push("ESO išklotinėje nerasta — paliekama pagal lapą");
    }
    return { meter: m, readings, skipped };
  });

  for (const p of plan) {
    console.log(`\n${p.meter.name}:`);
    console.log(p.readings.map((r) => `${ym(r.key)} ${r.value}${r.used === null ? "" : ` (+${r.used})`}`).join(" · "));
    for (const s of p.skipped) console.log(`  ! ${s}`);
  }

  const prisma = new PrismaClient();
  try {
    const buildings = await prisma.building.findMany({ where: { name: buildingName } });
    if (buildings.length !== 1) {
      console.error(`Rasta ${buildings.length} objektų pavadinimu „${buildingName}“ — reikia lygiai vieno.`);
      process.exit(1);
    }
    const building = buildings[0];
    if (area !== null) console.log(`\nBendras projekto plotas: ${building.totalArea ?? "—"} → ${area} m²`);
    if (!apply) {
      console.log("\nNieko neįrašyta (bandomasis paleidimas). Įrašyti: pridėkite --apply.");
      return;
    }
    if (area !== null) await prisma.building.update({ where: { id: building.id }, data: { totalArea: area } });
    let written = 0;
    for (const p of plan) {
      const meter = await prisma.commonMeter.upsert({
        where: { buildingId_name: { buildingId: building.id, name: p.meter.name } },
        create: { buildingId: building.id, name: p.meter.name, esoObjectNumber: p.meter.eso, sortOrder: p.meter.sortOrder },
        update: {},
      });
      for (const r of p.readings) {
        const year = Math.floor(r.key / 12);
        const month = (r.key % 12) + 1;
        await prisma.commonMeterReading.upsert({
          where: { meterId_year_month: { meterId: meter.id, year, month } },
          create: { meterId: meter.id, year, month, electricity: r.value },
          update: { electricity: r.value },
        });
        written++;
      }
    }
    await prisma.auditLog.create({
      data: {
        organizationId: building.organizationId,
        actorName: "Importas (bendri skaitliukai)",
        action: "import.sheets",
        entityType: "building",
        entityId: building.id,
        summary: `${building.name}: laiptinių ir parkingo elektros parodymai iš lapo „${tab}“, ${written} įrašų`,
      },
    });
    console.log(`\nĮrašyta parodymų: ${written}.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
