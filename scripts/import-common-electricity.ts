/**
 * „Bendra elektra be PVM“ (€/m²) from the „Elektra“ sheet's row 26 into the
 * monthly tariffs, checked against the app's own calculation:
 *
 *   (V I S O kWh − Viso Butai kWh) × the previous month's „Vieno kWt kaina be PVM“ ÷ area (A3)
 *
 *   npm run import:common-electricity -- --building "Monopolio Namai" \
 *     --sheet 1uN7slL9H-XJgFn1QFRw0izzkwrPFCNO4_PXxiF4Jxbo [--tab Elektra] [--from 2025-01] [--apply]
 *
 * The app also adds the stairwells' and parking's power charge (galios
 * dedamoji, from the ESO statements); the sheet does not — shown apart.
 *
 * Only months without a stored value are written (the sheet's value is what
 * was billed); a stored value is never changed.
 */
import { readFileSync } from "node:fs";
import { JWT } from "google-auth-library";
import { PrismaClient } from "@prisma/client";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}
const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/\s+/g, "");
const ym = (k: number) => `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, "0")}`;
const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  const n = Number(String(v ?? "").replace(/\s/g, "").replace(",", "."));
  return String(v ?? "").trim() !== "" && Number.isFinite(n) ? n : null;
};
const f = (v: number | null, d: number) => (v === null ? "—" : v.toFixed(d).replace(".", ","));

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
  const total = rowOf("V I S O");
  const apartments = rowOf("Viso Butai, kWt");
  const price = rowOf("Vieno kWt kaina be PVM");
  const common = rowOf("Bendra elektra be PVM");
  const sheetArea = num(raw[2]?.[0]); // A3

  const prisma = new PrismaClient();
  try {
    const buildings = await prisma.building.findMany({ where: { name: buildingName } });
    if (buildings.length !== 1) {
      console.error(`Rasta ${buildings.length} objektų pavadinimu „${buildingName}“ — reikia lygiai vieno.`);
      process.exit(1);
    }
    const building = buildings[0];
    const tariffs = new Map((await prisma.tariffMonth.findMany({ where: { buildingId: building.id } })).map((t) => [t.year * 12 + t.month - 1, t]));
    const months = await prisma.electricityMonth.findMany({ where: { buildingId: building.id } });
    const split = new Map(months.map((e) => [e.year * 12 + e.month - 1, e.commonKwh]));
    const fees = new Map(months.map((e) => [e.year * 12 + e.month - 1, e.commonPowerFeeNetMilli]));
    const area = building.totalArea;
    console.log(`Plotas: lape (A3) ${sheetArea ?? "—"} m², objekte ${area ?? "—"} m²${sheetArea !== area ? " — NESUTAMPA" : ""}.\n`);

    // Month columns: header "YY-MM".
    const cols: Array<{ k: number; c: number }> = [];
    (shown[0] ?? []).forEach((h, c) => {
      const m = /^(\d{2})-(\d{2})$/.exec(String(h ?? "").trim());
      if (m) cols.push({ k: (2000 + Number(m[1])) * 12 + Number(m[2]) - 1, c });
    });
    const colOf = new Map(cols.map((x) => [x.k, x.c]));

    console.log("Mėnuo   | Bendros kWh | Ankst. kaina | Lapas (26 eil.) | Lapo formulė | Programa | Dedamoji € | Su dedamąja | Įrašyta");
    type Row = { k: number; sheet: number | null };
    const rows: Row[] = [];
    let differ = 0;
    for (const { k, c } of cols) {
      if (k < fromKey) continue;
      const all = num(total[c]);
      const apts = num(apartments[c]);
      if (!all) continue; // month not in yet
      const prevC = colOf.get(k - 1);
      const prevPrice = prevC === undefined ? null : num(price[prevC]);
      const sheet = num(common[c]);
      const kwh = apts === null ? null : all - apts;
      const formula = kwh !== null && prevPrice !== null && sheetArea ? (kwh * prevPrice) / sheetArea : null;
      const appKwh = split.get(k) ?? null;
      const appPrice = tariffs.get(k - 1)?.electricityMicro ?? null;
      const app = appKwh !== null && appPrice !== null && area ? (appKwh * appPrice) / 1e6 / area : null;
      const fee = fees.get(k) ?? null;
      const withFee = app !== null && fee !== null && area ? app + fee / 1000 / area : null;
      const stored = tariffs.get(k)?.commonElectricityMicro ?? null;
      const off = sheet !== null && app !== null && Math.abs(sheet - app) >= 0.0005;
      if (off) differ++;
      console.log(
        [
          ym(k),
          f(kwh, 0).padStart(11),
          f(prevPrice, 4).padStart(12),
          f(sheet, 4).padStart(15),
          f(formula, 4).padStart(12),
          `${f(app, 4)}${off ? " ≠" : ""}`.padStart(8),
          f(fee === null ? null : fee / 1000, 2).padStart(10),
          f(withFee, 4).padStart(11),
          stored === null ? "—" : f(stored / 1e6, 4),
        ].join(" | ")
      );
      rows.push({ k, sheet });
    }
    console.log(
      `\n„Programa“ = bendros kWh iš elektros padalijimo × praėjusio mėn. įrašyta elektros kaina (3 sk. po kablelio) ÷ objekto plotas.` +
        `\n„Su dedamąja“ = ir laiptinių bei parkingo galios dedamoji ÷ plotas (taip programa skaičiuoja naujus mėnesius).` +
        `\n${differ ? `${differ} mėn. skiriasi nuo lapo daugiau nei 0,0005 €/m² — patikrinkite.` : "Visi mėnesiai sutampa su lapu (iki 0,0005 €/m²)."}`
    );

    const toWrite = rows.filter((r) => r.sheet !== null && r.sheet > 0 && tariffs.get(r.k)?.commonElectricityMicro == null);
    const zero = rows.filter((r) => !r.sheet).map((r) => ym(r.k));
    if (zero.length) console.log(`Lape 0 arba tuščia (neįrašoma): ${zero.join(", ")}.`);
    console.log(`Įrašytinų reikšmių: ${toWrite.length} (jau įrašytos nekeičiamos).`);
    if (!apply) {
      console.log("Nieko neįrašyta (bandomasis paleidimas). Įrašyti: pridėkite --apply.");
      return;
    }
    for (const r of toWrite) {
      const value = Math.round(r.sheet! * 1e6);
      const year = Math.floor(r.k / 12);
      const month = (r.k % 12) + 1;
      await prisma.tariffMonth.upsert({
        where: { buildingId_year_month: { buildingId: building.id, year, month } },
        create: { buildingId: building.id, year, month, commonElectricityMicro: value },
        update: { commonElectricityMicro: value },
      });
    }
    await prisma.auditLog.create({
      data: {
        organizationId: building.organizationId,
        actorName: "Importas (bendra elektra)",
        action: "tariff.update",
        entityType: "building",
        entityId: building.id,
        summary: `${building.name}: bendra elektra €/m² iš lapo „${tab}“, ${toWrite.length} mėn.`,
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
