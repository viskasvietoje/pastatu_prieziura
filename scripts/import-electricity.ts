/**
 * Brings the electricity bills and kWh from the „Elektra“ sheet: ESO and Enefit
 * invoices (SupplierInvoice, VAT worked out at 21 %, an invoice uploaded from its
 * PDF is kept), the kWh split (ElectricityMonth) and each month's price (TariffMonth).
 *
 *   npm run import:electricity -- --building "Monopolio Namai" \
 *     --sheet 1uN7slL9H-XJgFn1QFRw0izzkwrPFCNO4_PXxiF4Jxbo [--tab Elektra] [--from 2025-01] [--apply]
 *
 * Rows are found by their label in column A: „Viso Butai, kWt“, „V I S O“,
 * „Sumoketa ESO“, „Dedamoji kaina/men“, „Sumoketa Enefit“, „Vieno kWt kaina be PVM“.
 * The price calculated here is compared with the sheet's own.
 */
import { readFileSync } from "node:fs";
import { JWT } from "google-auth-library";
import { PrismaClient } from "@prisma/client";

/** The sheet's own way: amounts with VAT, (ESO − dedamoji + Enefit) ÷ kWh ÷ 1,21. */
type ElectricityInputs = {
  esoMilli: number | null;
  powerFeeMilli: number | null;
  supplierMilli: number | null;
  apartmentsKwh: number | null;
  commonKwh: number | null;
};
function electricityPriceMicro(e: ElectricityInputs): number | null {
  const kwh = (e.apartmentsKwh ?? 0) + (e.commonKwh ?? 0);
  if ((!e.esoMilli && !e.supplierMilli) || kwh <= 0) return null;
  const forKwh = (e.esoMilli ? e.esoMilli - (e.powerFeeMilli ?? 0) : 0) + (e.supplierMilli ?? 0);
  const eur = forKwh / 1000 / kwh / 1.21;
  return Math.round(Number((eur * 1000).toPrecision(12))) * 1000;
}
const netOf = (gross: number) => Math.round(gross / 1.21 / 10) * 10;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}
const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/\s+/g, "");
const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;
const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  const n = Number(String(v ?? "").replace(/\s/g, "").replace(",", "."));
  return String(v ?? "").trim() !== "" && Number.isFinite(n) ? n : null;
};
const fmt = (v: number | null, d = 0) => (v === null ? "—" : v.toFixed(d));

async function main() {
  const buildingName = arg("building");
  const sheetArg = arg("sheet");
  const sheetId = sheetArg ? (/\/d\/([\w-]+)/.exec(sheetArg)?.[1] ?? sheetArg.trim()) : undefined;
  const tab = arg("tab") ?? "Elektra";
  const fromM = /^(\d{4})-(\d{2})$/.exec(arg("from") ?? "2025-01");
  const apply = process.argv.includes("--apply");
  if (!buildingName || !sheetId || !fromM) {
    console.error('Naudojimas: --building "<objektas>" --sheet <id arba nuoroda> [--tab Elektra] [--from YYYY-MM] [--apply]');
    process.exit(1);
  }
  const fromKey = Number(fromM[1]) * 12 + Number(fromM[2]) - 1;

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

  const rowOf = (label: string) => {
    const i = shown.findIndex((r) => norm(r[0]) === norm(label));
    if (i === -1) throw new Error(`Lape „${tab}“ nerasta eilutė „${label}“ (A stulpelis).`);
    return raw[i] ?? [];
  };
  const apartments = rowOf("Viso Butai, kWt");
  const total = rowOf("V I S O");
  const eso = rowOf("Sumoketa ESO");
  const powerFee = rowOf("Dedamoji kaina/men");
  const supplier = rowOf("Sumoketa Enefit");
  // „EUR, skirti kWtams“ = ESO − dedamoji, sometimes typed over by hand.
  const esoForKwh = rowOf("EUR, skirti kWtams");
  const sheetPrice = rowOf("Vieno kWt kaina be PVM");

  type Month = { year: number; month: number; inputs: ElectricityInputs; price: number | null; sheet: number | null };
  const months: Month[] = [];
  const overridden: string[] = [];
  (shown[0] ?? []).forEach((h, c) => {
    const m = /^(\d{2})-(\d{2})$/.exec(String(h ?? "").trim());
    if (!m) return;
    const year = 2000 + Number(m[1]);
    const month = Number(m[2]);
    if (year * 12 + month - 1 < fromKey) return;
    const esoEur = num(eso[c]);
    const supplierEur = num(supplier[c]);
    if (!esoEur && !supplierEur) return; // bills not in yet
    const apts = num(apartments[c]);
    const all = num(total[c]);
    const feeEur = num(powerFee[c]);
    const forKwh = num(esoForKwh[c]);
    // A hand-typed „EUR, skirti kWtams“ wins: the power fee is what makes it up.
    const feeUsed = esoEur && forKwh !== null && feeEur !== null && Math.abs(esoEur - feeEur - forKwh) > 0.005 ? esoEur - forKwh : feeEur;
    if (feeUsed !== feeEur) overridden.push(`${ym(year, month)}: „EUR, skirti kWtams“ ${forKwh} (ne ${(esoEur! - feeEur!).toFixed(2)}) — dedamoji imama ${feeUsed?.toFixed(2)} €`);
    const inputs: ElectricityInputs = {
      esoMilli: esoEur === null ? null : Math.round(esoEur * 1000),
      powerFeeMilli: feeUsed === null ? null : Math.round(feeUsed * 1000),
      supplierMilli: supplierEur === null ? null : Math.round(supplierEur * 1000),
      apartmentsKwh: apts === null ? null : Math.round(apts),
      commonKwh: all === null ? null : Math.round(all - (apts ?? 0)),
    };
    const s = num(sheetPrice[c]);
    months.push({ year, month, inputs, price: electricityPriceMicro(inputs), sheet: s === null ? null : Math.round(Number((s * 1000).toPrecision(12))) * 1000 });
  });

  const prisma = new PrismaClient();
  try {
    const buildings = await prisma.building.findMany({ where: { name: buildingName } });
    if (buildings.length !== 1) {
      console.error(`Rasta ${buildings.length} objektų pavadinimu „${buildingName}“ — reikia lygiai vieno.`);
      process.exit(1);
    }
    const building = buildings[0];
    const tariffs = new Map(
      (await prisma.tariffMonth.findMany({ where: { buildingId: building.id } })).map((t) => [ym(t.year, t.month), t.electricityMicro])
    );

    console.log("Mėnuo   | Butai kWh | Bendros kWh | ESO €   | Dedamoji € | Enefit € | Kaina €/kWh | Lape  | Buvo");
    let differ = 0;
    for (const m of months) {
      const same = m.price === m.sheet;
      if (!same) differ++;
      const before = tariffs.get(ym(m.year, m.month));
      console.log(
        [
          ym(m.year, m.month),
          fmt(m.inputs.apartmentsKwh).padStart(9),
          fmt(m.inputs.commonKwh).padStart(11),
          fmt(m.inputs.esoMilli && m.inputs.esoMilli / 1000, 2).padStart(7),
          fmt(m.inputs.powerFeeMilli && m.inputs.powerFeeMilli / 1000, 2).padStart(10),
          fmt(m.inputs.supplierMilli && m.inputs.supplierMilli / 1000, 2).padStart(8),
          fmt(m.price && m.price / 1e6, 3).padStart(11),
          `${fmt(m.sheet && m.sheet / 1e6, 3)}${same ? " " : "≠"}`,
          before == null ? "—" : (before / 1e6).toFixed(3),
        ].join(" | ")
      );
    }
    if (overridden.length) {
      console.log("\nLape ranka pataisyta:");
      for (const o of overridden) console.log(`  - ${o}`);
    }
    console.log(`\nMėnesių: ${months.length}${differ ? `; ${differ} nesutampa su lapo kaina — patikrinkite` : "; visos kainos sutampa su lapu"}.`);
    if (!apply) {
      console.log("Nieko neįrašyta (bandomasis paleidimas). Įrašyti: pridėkite --apply.");
      return;
    }
    const NOTE = `Iš „${tab}“ lapo, PVM apskaičiuotas`;
    let kept = 0;
    for (const m of months) {
      const where = { buildingId_year_month: { buildingId: building.id, year: m.year, month: m.month } };
      const { apartmentsKwh, commonKwh, esoMilli, powerFeeMilli, supplierMilli } = m.inputs;
      await prisma.electricityMonth.upsert({
        where,
        create: { buildingId: building.id, year: m.year, month: m.month, apartmentsKwh, commonKwh, note: `Iš lapo „${tab}“` },
        update: { apartmentsKwh, commonKwh },
      });
      const invoices: Array<["ESO" | "ENEFIT", number | null]> = [
        ["ESO", esoMilli],
        ["ENEFIT", supplierMilli],
      ];
      let fromPdf = false;
      for (const [supplier, gross] of invoices) {
        if (gross === null) continue;
        const key = { buildingId_supplier_year_month_buyer_docKey: { buildingId: building.id, supplier, year: m.year, month: m.month, buyer: "", docKey: "" } };
        const existing = await prisma.supplierInvoice.findUnique({ where: key });
        if (existing && !existing.note?.includes("lapo")) {
          kept++;
          fromPdf = true;
          continue; // uploaded from the invoice PDF or a statement
        }
        const net = netOf(gross);
        const data = {
          netMilli: net,
          vatMilli: gross - net,
          totalMilli: gross,
          powerFeeNetMilli: supplier === "ESO" && powerFeeMilli !== null ? netOf(powerFeeMilli) : null,
          kwh: supplier === "ESO" && (apartmentsKwh !== null || commonKwh !== null) ? (apartmentsKwh ?? 0) + (commonKwh ?? 0) : null,
          note: NOTE,
        };
        await prisma.supplierInvoice.upsert({
          where: key,
          create: { buildingId: building.id, supplier, year: m.year, month: m.month, ...data },
          update: data,
        });
      }
      // The sheet's own price is what was billed; a month with invoices from PDF keeps its own.
      const price = m.sheet ?? m.price;
      if (price !== null && !fromPdf) {
        await prisma.tariffMonth.upsert({
          where,
          create: { buildingId: building.id, year: m.year, month: m.month, electricityMicro: price },
          update: { electricityMicro: price },
        });
      }
    }
    if (kept) console.log(`Paliktos ${kept} sąskaitos, įkeltos iš PDF (tų mėnesių kaina neperrašyta).`);
    await prisma.auditLog.create({
      data: {
        organizationId: building.organizationId,
        actorName: "Importas (elektra)",
        action: "tariff.update",
        entityType: "building",
        entityId: building.id,
        summary: `${building.name}: elektros sąskaitos ir kainos iš lapo „${tab}“, ${months.length} mėn.`,
      },
    });
    console.log("Įrašyta.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
