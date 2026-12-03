/**
 * Imports meter-reading history (ŠV / KV / VST) from a Google Sheet into one
 * building, matching units by Projektinis nr.
 *
 *   npm run import:readings -- --building "Monopolio Namai" \
 *     --sheet 1aajonVnUcbtJpMnDxY445RRdIIwfarZgNX_tvNaN_K8 --tabs AA,BB,CC [--dry-run]
 *
 * Auth: a Google service account the sheet is shared with. Key file path from
 * GOOGLE_APPLICATION_CREDENTIALS (default /app/secrets/google-service-account.json).
 */
import { readFileSync } from "node:fs";
import { GoogleAuth } from "google-auth-library";
import { PrismaClient } from "@prisma/client";
import { parseReadingsSheet } from "../src/lib/sheet-readings-parser";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

async function main() {
  const buildingName = arg("building");
  const sheetId = arg("sheet");
  const tabs = (arg("tabs") ?? "AA,BB,CC").split(",").map((t) => t.trim()).filter(Boolean);
  const dryRun = process.argv.includes("--dry-run");

  if (!buildingName || !sheetId) {
    console.error('Naudojimas: --building "<objekto pavadinimas>" --sheet <spreadsheetId> [--tabs AA,BB,CC] [--dry-run]');
    process.exit(1);
  }

  const keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS ?? "/app/secrets/google-service-account.json";
  const auth = new GoogleAuth({
    credentials: JSON.parse(readFileSync(keyFile, "utf8")),
    scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
  });

  const now = new Date();
  const currentKey = now.getFullYear() * 12 + now.getMonth() + 1;
  const client = await auth.getClient();

  const prisma = new PrismaClient();
  try {
    const buildings = await prisma.building.findMany({ where: { name: buildingName } });
    if (buildings.length !== 1) {
      console.error(`Rasta ${buildings.length} objektų pavadinimu „${buildingName}" — reikia lygiai vieno.`);
      process.exit(1);
    }
    const building = buildings[0];

    const units = await prisma.unit.findMany({
      where: { buildingId: building.id, projectNumber: { not: null } },
      select: { id: true, projectNumber: true },
    });
    const unitByProject = new Map(units.map((u) => [u.projectNumber!.toUpperCase(), u.id]));

    let written = 0;
    let skippedFuture = 0;
    let minKey = Infinity;
    let maxKey = -Infinity;
    const unknown = new Set<string>();

    for (const tab of tabs) {
      const res = await client.request<{ values?: string[][] }>({
        url: `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(tab)}?valueRenderOption=FORMATTED_VALUE`,
      });
      const { readings, periods } = parseReadingsSheet(res.data.values ?? []);
      console.log(`Lapas ${tab}: ${periods.length} periodai (${periods.join(", ")}), ${readings.length} rodmenų įrašai`);

      for (const r of readings) {
        const key = r.year * 12 + r.month;
        if (key > currentKey) {
          skippedFuture++;
          continue;
        }
        minKey = Math.min(minKey, key);
        maxKey = Math.max(maxKey, key);
        const unitId = unitByProject.get(r.projectNumber.toUpperCase());
        if (!unitId) {
          unknown.add(r.projectNumber);
          continue;
        }
        if (dryRun) {
          written++;
          continue;
        }
        const data = {
          coldWater: r.coldWater,
          hotWater: r.hotWater,
          heating: r.heating,
          status: "SUBMITTED" as const,
          submittedAt: new Date(),
        };
        await prisma.meterReading.upsert({
          where: { unitId_year_month: { unitId, year: r.year, month: r.month } },
          create: { unitId, year: r.year, month: r.month, ...data },
          update: data,
        });
        written++;
      }
    }

    const fmt = (k: number) => `${Math.floor((k - 1) / 12)}-${String(((k - 1) % 12) + 1).padStart(2, "0")}`;
    console.log(`${dryRun ? "[bandomasis] Būtų įrašyta" : "Įrašyta"}: ${written}`);
    if (Number.isFinite(minKey)) console.log(`Laikotarpis: ${fmt(minKey)} – ${fmt(maxKey)}`);
    if (skippedFuture) console.log(`Praleista ateities mėnesių įrašų: ${skippedFuture}`);
    if (unknown.size) {
      console.log(`Nerasti projektiniai nr. objekte „${building.name}" (${unknown.size}): ${[...unknown].sort().join(", ")}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
