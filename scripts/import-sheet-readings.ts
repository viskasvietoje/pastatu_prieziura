/**
 * Imports meter-reading history from Google Sheets into one building.
 *
 *   Water + heating (ŠV / KV / VST), units matched by Projektinis nr.:
 *     npm run import:readings -- --building "Monopolio Namai" \
 *       --sheet 1aajonVnUcbtJpMnDxY445RRdIIwfarZgNX_tvNaN_K8 --tabs AA,BB,CC [--dry-run]
 *
 *   Electricity (monthly kWh), units matched by Skaitliuko nr.:
 *     npm run import:readings -- --kind electricity --building "Monopolio Namai" \
 *       --sheet 1uN7slL9H-XJgFn1QFRw0izzkwrPFCNO4_PXxiF4Jxbo --tabs AA-E,BB-E,CC-E [--dry-run]
 *
 * Each kind only writes its own columns, so the two imports don't overwrite
 * each other. Months after the current one are never imported.
 *
 * --month 2026-11: only that month (several: 2026-10,2026-11). Then a cell left
 * empty in the sheet keeps the app's value, and each change is listed.
 *
 * Auth: a Google service account the sheet is shared with. Key file path from
 * GOOGLE_APPLICATION_CREDENTIALS (default /app/secrets/google-service-account.json).
 */
import { readFileSync } from "node:fs";
import { GoogleAuth } from "google-auth-library";
import { PrismaClient } from "@prisma/client";
import {
  normalizeMeterNumber,
  parseElectricitySheet,
  parseReadingsSheet,
} from "../src/lib/sheet-readings-parser";

type Row = {
  matchKey: string;
  sheetProjectNumber: string;
  year: number;
  month: number;
  data: {
    coldWater?: number | null;
    hotWater?: number | null;
    heating?: number | null;
    electricity?: number;
    electricityLegacy?: boolean;
  };
};

const FIELD_LT: Record<string, string> = { coldWater: "ŠV", hotWater: "KV", heating: "šildymas", electricity: "elektra" };

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

async function main() {
  const kind = arg("kind") ?? "water";
  const buildingName = arg("building");
  const sheetId = arg("sheet");
  const defaultTabs = kind === "electricity" ? "AA-E,BB-E,CC-E" : "AA,BB,CC";
  const tabs = (arg("tabs") ?? defaultTabs).split(",").map((t) => t.trim()).filter(Boolean);
  const dryRun = process.argv.includes("--dry-run");
  const onlyMonths = arg("month")
    ? new Set(
        arg("month")!
          .split(",")
          .map((m) => /^(\d{4})-(\d{1,2})$/.exec(m.trim()))
          .filter((m): m is RegExpExecArray => !!m)
          .map((m) => Number(m[1]) * 12 + Number(m[2]))
      )
    : null;
  if (arg("month") && !onlyMonths?.size) {
    console.error("--month: nurodykite mėnesį kaip 2026-11");
    process.exit(1);
  }

  if (!buildingName || !sheetId || (kind !== "water" && kind !== "electricity")) {
    console.error(
      'Naudojimas: [--kind water|electricity] --building "<objekto pavadinimas>" --sheet <spreadsheetId> [--tabs ...] [--dry-run]'
    );
    process.exit(1);
  }

  const keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS ?? "/app/secrets/google-service-account.json";
  const auth = new GoogleAuth({
    credentials: JSON.parse(readFileSync(keyFile, "utf8")),
    scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
  });
  const client = await auth.getClient();

  const now = new Date();
  const currentKey = now.getFullYear() * 12 + now.getMonth() + 1;

  const prisma = new PrismaClient();
  try {
    const buildings = await prisma.building.findMany({ where: { name: buildingName } });
    if (buildings.length !== 1) {
      console.error(`Rasta ${buildings.length} objektų pavadinimu „${buildingName}" — reikia lygiai vieno.`);
      process.exit(1);
    }
    const building = buildings[0];

    const units = await prisma.unit.findMany({
      where: { buildingId: building.id },
      select: { id: true, projectNumber: true, objectNumber: true, meterNumber: true },
    });
    const unitByKey = new Map<string, { id: string; projectNumber: string | null }>();
    for (const u of units) {
      // Electricity: the sheet's meter column is the ESO object number or the meter number.
      const keys = kind === "electricity" ? [u.objectNumber, u.meterNumber].filter((v): v is string => !!v).map(normalizeMeterNumber) : [u.projectNumber?.toUpperCase()];
      for (const key of keys) if (key) unitByKey.set(key, { id: u.id, projectNumber: u.projectNumber });
    }

    let written = 0;
    let unchanged = 0;
    let skippedFuture = 0;
    let keptMeterReadings = 0;
    let minKey = Infinity;
    let maxKey = -Infinity;
    const unknown = new Set<string>();
    const projectMismatch = new Set<string>();

    for (const tab of tabs) {
      const res = await client.request<{ values?: string[][] }>({
        url: `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(tab)}?valueRenderOption=FORMATTED_VALUE`,
      });
      const values = res.data.values ?? [];

      let rows: Row[];
      let periods: string[];
      if (kind === "electricity") {
        const parsed = parseElectricitySheet(values);
        periods = parsed.periods;
        rows = parsed.readings.map((r) => ({
          matchKey: r.meterNumber,
          sheetProjectNumber: r.projectNumber,
          year: r.year,
          month: r.month,
          // Sheets hold each month's consumption, not a meter reading.
          data: { electricity: r.electricity, electricityLegacy: true },
        }));
      } else {
        const parsed = parseReadingsSheet(values);
        periods = parsed.periods;
        rows = parsed.readings.map((r) => ({
          matchKey: r.projectNumber.toUpperCase(),
          sheetProjectNumber: r.projectNumber,
          year: r.year,
          month: r.month,
          data: { coldWater: r.coldWater, hotWater: r.hotWater, heating: r.heating },
        }));
      }
      console.log(`Lapas ${tab}: ${periods.length} periodai (${periods[0] ?? "—"} … ${periods.at(-1) ?? "—"}), ${rows.length} įrašai`);

      for (const r of rows) {
        const key = r.year * 12 + r.month;
        if (key > currentKey) {
          skippedFuture++;
          continue;
        }
        if (onlyMonths && !onlyMonths.has(key)) continue;
        const unit = unitByKey.get(r.matchKey);
        if (!unit) {
          unknown.add(kind === "electricity" ? `${r.matchKey} (${r.sheetProjectNumber})` : r.matchKey);
          continue;
        }
        if (
          kind === "electricity" &&
          unit.projectNumber &&
          unit.projectNumber.toUpperCase() !== r.sheetProjectNumber.toUpperCase()
        ) {
          projectMismatch.add(`${r.matchKey}: lentelėje ${r.sheetProjectNumber}, sistemoje ${unit.projectNumber}`);
        }
        minKey = Math.min(minKey, key);
        maxKey = Math.max(maxKey, key);
        if (onlyMonths) {
          // One month: an empty cell keeps the app's value; the changes are listed.
          const data = Object.fromEntries(Object.entries(r.data).filter(([, v]) => v !== null && v !== undefined)) as Row["data"];
          const existing = await prisma.meterReading.findUnique({
            where: { unitId_year_month: { unitId: unit.id, year: r.year, month: r.month } },
          });
          if (kind === "electricity" && existing && existing.electricity !== null && !existing.electricityLegacy) {
            keptMeterReadings++;
            continue;
          }
          const changed = Object.entries(data).filter(([k, v]) => (existing as Record<string, unknown> | null)?.[k] !== v);
          if (!changed.length) {
            unchanged++;
            continue;
          }
          console.log(
            `  ${unit.projectNumber ?? r.matchKey} ${r.year}-${String(r.month).padStart(2, "0")}: ${changed
              .filter(([k]) => k !== "electricityLegacy")
              .map(([k, v]) => `${FIELD_LT[k] ?? k} ${(existing as Record<string, unknown> | null)?.[k] ?? "—"} → ${v}`)
              .join(", ")}`
          );
          written++;
          if (dryRun) continue;
          await prisma.meterReading.upsert({
            where: { unitId_year_month: { unitId: unit.id, year: r.year, month: r.month } },
            create: { unitId: unit.id, year: r.year, month: r.month, ...data, status: "SUBMITTED", submittedAt: new Date() },
            update: data,
          });
          continue;
        }
        if (dryRun) {
          written++;
          continue;
        }
        if (kind === "electricity") {
          const existing = await prisma.meterReading.findUnique({
            where: { unitId_year_month: { unitId: unit.id, year: r.year, month: r.month } },
            select: { electricity: true, electricityLegacy: true },
          });
          // Never overwrite a real meter reading (e.g. approved from an ESO statement).
          if (existing && existing.electricity !== null && !existing.electricityLegacy) {
            keptMeterReadings++;
            continue;
          }
        }
        const data = { ...r.data, status: "SUBMITTED" as const, submittedAt: new Date() };
        await prisma.meterReading.upsert({
          where: { unitId_year_month: { unitId: unit.id, year: r.year, month: r.month } },
          create: { unitId: unit.id, year: r.year, month: r.month, ...data },
          update: data,
        });
        written++;
      }
    }

    const fmt = (k: number) => `${Math.floor((k - 1) / 12)}-${String(((k - 1) % 12) + 1).padStart(2, "0")}`;
    console.log(`${dryRun ? "[bandomasis] Būtų įrašyta" : "Įrašyta"}: ${written}`);
    if (Number.isFinite(minKey)) console.log(`Laikotarpis: ${fmt(minKey)} – ${fmt(maxKey)}`);
    if (unchanged) console.log(`Jau sutampa su sistema: ${unchanged}`);
    if (skippedFuture) console.log(`Praleista ateities mėnesių įrašų: ${skippedFuture}`);
    if (keptMeterReadings) console.log(`Nepakeista (jau yra skaitliuko parodymas): ${keptMeterReadings}`);
    if (unknown.size) {
      const what = kind === "electricity" ? "skaitliukų nr." : "projektiniai nr.";
      console.log(`Nerasti ${what} objekte „${building.name}" (${unknown.size}): ${[...unknown].sort().join(", ")}`);
    }
    if (projectMismatch.size) {
      console.log(`Skaitliukas priskirtas kitam butui nei lentelėje (${projectMismatch.size}):`);
      for (const m of [...projectMismatch].sort()) console.log(`  ${m}`);
    }
    if (!dryRun) {
      await prisma.auditLog.create({
        data: {
          organizationId: building.organizationId,
          userId: null,
          actorName: "Importo skriptas",
          action: "import.sheets",
          entityType: "building",
          entityId: building.id,
          summary: `${kind === "electricity" ? "Elektros" : "Vandens ir šildymo"} rodmenų importas iš Google Sheets į „${
            building.name
          }" (lapai ${tabs.join(", ")}): įrašyta ${written}${
            Number.isFinite(minKey) ? `, laikotarpis ${fmt(minKey)} – ${fmt(maxKey)}` : ""
          }`,
          details: { sheetId, tabs, kind, written },
        },
      });
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
