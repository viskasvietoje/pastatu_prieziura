/**
 * Mokėtojų sinonimai iš senos sistemos failo config/payer-aliases*.json
 * ({"Mokėtojo vardas banke": "A1-01", ...}) → PayerAlias.
 * Jau esami (išmokti įkeliant banko išrašus) neperrašomi.
 *
 *   npm run import:payer-aliases -- --building "Monopolio Namai" --file /app/import/payer-aliases.json [--apply]
 */
import { readFileSync } from "fs";
import { PrismaClient } from "@prisma/client";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

async function main() {
  const buildingName = arg("building");
  const file = arg("file");
  const apply = process.argv.includes("--apply");
  if (!buildingName || !file) {
    console.error('Naudojimas: --building "<pavadinimas>" --file <payer-aliases.json> [--apply]');
    process.exit(1);
  }
  const map = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
  const prisma = new PrismaClient();
  try {
    const buildings = await prisma.building.findMany({ where: { name: buildingName } });
    if (buildings.length !== 1) {
      console.error(`Rasta ${buildings.length} objektų pavadinimu „${buildingName}“ — reikia lygiai vieno.`);
      process.exit(1);
    }
    const building = buildings[0];
    const units = await prisma.unit.findMany({ where: { buildingId: building.id }, select: { id: true, projectNumber: true } });
    const unitByCode = new Map(units.map((u) => [(u.projectNumber ?? "").toUpperCase(), u.id]));
    const existing = new Set(
      (await prisma.payerAlias.findMany({ where: { buildingId: building.id }, select: { name: true } })).map((a) => a.name)
    );

    const rows: Array<{ buildingId: string; name: string; unitId: string }> = [];
    const unknown = new Map<string, number>();
    let kept = 0;
    for (const [rawName, rawCode] of Object.entries(map)) {
      const name = rawName.replace(/\s+/g, " ").trim();
      const unitId = unitByCode.get(String(rawCode).trim().toUpperCase());
      if (!name) continue;
      if (!unitId) {
        unknown.set(String(rawCode), (unknown.get(String(rawCode)) ?? 0) + 1);
        continue;
      }
      if (existing.has(name)) {
        kept++;
        continue;
      }
      existing.add(name);
      rows.push({ buildingId: building.id, name, unitId });
    }
    console.log(`Faile: ${Object.keys(map).length}; naujų: ${rows.length}; jau yra: ${kept}; nežinomų butų kodų: ${unknown.size}`);
    if (unknown.size) console.log(`  Nerasti kodai: ${[...unknown.entries()].map(([c, n]) => `${c} (${n})`).join(", ")}`);
    if (!apply) {
      console.log("Bandomasis paleidimas — nieko neįrašyta. Įrašyti: pridėkite --apply");
      return;
    }
    const { count } = await prisma.payerAlias.createMany({ data: rows, skipDuplicates: true });
    console.log(`Įrašyta sinonimų: ${count}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
