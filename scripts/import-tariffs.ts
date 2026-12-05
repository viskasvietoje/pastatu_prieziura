/**
 * Fills a building's monthly tariffs: heating and hot water from miestogijos.lt
 * (business prices without VAT), cold water and meter fee from the fixed
 * Vilniaus vandenys list. Electricity is left as it is.
 *
 *   npm run import:tariffs -- --building "Monopolio Namai" [--from 2025-01] [--to 2026-11] [--apply]
 *
 * --to defaults to the last finished month (the current one is preliminary).
 */
import { PrismaClient } from "@prisma/client";
import { externalPrices, lastFinalMonth, saveExternalPrices, type ExternalPrices } from "../src/lib/tariffs/sync";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}
const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;
const parseYm = (s: string | undefined) => {
  const m = s ? /^(\d{4})-(\d{2})$/.exec(s) : null;
  return m ? { year: Number(m[1]), month: Number(m[2]) } : null;
};
const eur = (micro: number | null | undefined, digits: number) => (micro === null || micro === undefined ? "—" : (micro / 1_000_000).toFixed(digits));

async function main() {
  const buildingName = arg("building");
  const from = parseYm(arg("from") ?? "2025-01");
  const to = arg("to") ? parseYm(arg("to")) : lastFinalMonth();
  const apply = process.argv.includes("--apply");
  if (!buildingName || !from || !to) {
    console.error('Naudojimas: --building "<objektas>" [--from YYYY-MM] [--to YYYY-MM] [--apply]');
    process.exit(1);
  }

  const prisma = new PrismaClient();
  try {
    const buildings = await prisma.building.findMany({ where: { name: buildingName } });
    if (buildings.length !== 1) {
      console.error(`Rasta ${buildings.length} objektų pavadinimu „${buildingName}“ — reikia lygiai vieno.`);
      process.exit(1);
    }
    const building = buildings[0];
    const existing = new Map(
      (await prisma.tariffMonth.findMany({ where: { buildingId: building.id } })).map((t) => [ym(t.year, t.month), t])
    );

    console.log(`${building.name}: ${ym(from.year, from.month)} – ${ym(to.year, to.month)}`);
    console.log("Mėnuo    | Šildymas €/kWh   | Karštas v. €/m³ | Šaltas v. €/m³ | Skaitiklis € | Elektra €/kWh");
    const found: Array<{ year: number; month: number; prices: ExternalPrices }> = [];
    const failed: string[] = [];
    for (let k = from.year * 12 + from.month - 1; k <= to.year * 12 + to.month - 1; k++) {
      const year = Math.floor(k / 12);
      const month = (k % 12) + 1;
      const old = existing.get(ym(year, month));
      try {
        const p = await externalPrices(year, month);
        found.push({ year, month, prices: p });
        const change = (a: number | null, b: number | null | undefined, d: number) =>
          a === null ? `${eur(b, d)} (lieka)` : b !== null && b !== undefined && b !== a ? `${eur(b, d)} → ${eur(a, d)}` : eur(a, d);
        console.log(
          [
            ym(year, month),
            change(p.heatingMicro, old?.heatingMicro, 4).padEnd(16),
            change(p.hotWaterMicro, old?.hotWaterMicro, 2).padEnd(15),
            change(p.coldWaterMicro, old?.coldWaterMicro, 2).padEnd(14),
            change(p.meterFeeMicro, old?.meterFeeMicro, 2).padEnd(12),
            eur(old?.electricityMicro, 3),
          ].join(" | ")
        );
      } catch (err) {
        failed.push(`${ym(year, month)}: ${(err as Error).message}`);
      }
    }
    if (failed.length) {
      console.log(`\nNepavyko (${failed.length}):`);
      for (const f of failed) console.log(`  - ${f}`);
    }
    if (!apply) {
      console.log("\nNieko neįrašyta (bandomasis paleidimas). Įrašyti: pridėkite --apply.");
      return;
    }
    for (const f of found) await saveExternalPrices(building.id, f.year, f.month, f.prices);
    await prisma.auditLog.create({
      data: {
        organizationId: building.organizationId,
        actorName: "Importas (tarifai)",
        action: "tariff.update",
        entityType: "building",
        entityId: building.id,
        summary: `${building.name}: Miesto gijos / Vilniaus vandenys tarifai ${found.length} mėn. (${ym(from.year, from.month)} – ${ym(to.year, to.month)})`,
      },
    });
    console.log(`\nĮrašyta mėnesių: ${found.length}.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
