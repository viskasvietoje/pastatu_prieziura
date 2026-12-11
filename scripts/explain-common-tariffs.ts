/**
 * Shows, part by part, how the common electricity and common heating (€/m²) of
 * one month are worked out in the app, next to the sheets the old system used.
 *
 *   npm run explain:common-tariffs -- --building "Monopolio Namai" --month 2026-10
 *
 * Reads only; changes nothing.
 */
import { readFileSync } from "node:fs";
import { JWT } from "google-auth-library";
import { PrismaClient } from "@prisma/client";
import { commonElectricityMethod } from "../src/lib/tariffs/common-electricity";
import { invoicedFor } from "../src/lib/unit-invoicing";

const ELECTRICITY_SHEET = "1uN7slL9H-XJgFn1QFRw0izzkwrPFCNO4_PXxiF4Jxbo"; // „Elektra“
const KMN_SHEET = "1AcmDSs_8-BA3ZI5aODmqmDLYIkBAiR4XgvnSLGS_SRg"; // „KMN“, VST eilutė

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}
const eur = (milli: number | null | undefined, d = 2) => (milli == null ? "—" : (milli / 1000).toFixed(d).replace(".", ","));
const dec = (v: number | null | undefined, d = 4) => (v == null ? "—" : v.toFixed(d).replace(".", ","));
const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  const n = Number(String(v ?? "").replace(/\s/g, "").replace(",", "."));
  return String(v ?? "").trim() !== "" && Number.isFinite(n) ? n : null;
};

async function sheetRow(sheetId: string, tab: string, label: string, header: string) {
  try {
    const keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS ?? "/app/secrets/google-service-account.json";
    const key = JSON.parse(readFileSync(keyFile, "utf8")) as { client_email: string; private_key: string };
    const client = new JWT({ email: key.client_email, key: key.private_key, scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"] });
    const res = await client.request<{ values?: unknown[][] }>({
      url: `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(`'${tab}'!A1:ZZ60`)}?valueRenderOption=UNFORMATTED_VALUE`,
    });
    const rows = res.data.values ?? [];
    const col = (rows[0] ?? []).findIndex((h) => String(h).trim() === header);
    const row = rows.find((r) => String(r[0] ?? "").trim().toUpperCase() === label.toUpperCase());
    if (col === -1) return `stulpelio „${header}“ nėra`;
    if (!row) return `eilutės „${label}“ nėra`;
    return num(row[col]);
  } catch (err) {
    return `nepavyko perskaityti (${(err as Error).message})`;
  }
}

async function main() {
  const buildingName = arg("building");
  const m = /^(\d{4})-(\d{2})$/.exec(arg("month") ?? "");
  if (!buildingName || !m) {
    console.error('Naudojimas: --building "<objektas>" --month YYYY-MM');
    process.exit(1);
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const key = year * 12 + month - 1;
  const header = `${String(year).slice(2)}-${m[2]}`; // sheets' "26-10"

  const prisma = new PrismaClient();
  try {
    const buildings = await prisma.building.findMany({ where: { name: buildingName } });
    if (buildings.length !== 1) {
      console.error(`Rasta ${buildings.length} objektų pavadinimu „${buildingName}“ — reikia lygiai vieno.`);
      process.exit(1);
    }
    const b = buildings[0];
    const area = b.totalArea;
    const ymOf = (k: number) => ({ year: Math.floor(k / 12), month: (k % 12) + 1 });
    const tariff = async (k: number) => prisma.tariffMonth.findUnique({ where: { buildingId_year_month: { buildingId: b.id, ...ymOf(k) } } });
    const t = await tariff(key);
    console.log(`${b.name}, ${header}; plotas ${area ?? "—"} m²\n`);

    // ---------- Common electricity ----------
    const split = await prisma.electricityMonth.findUnique({ where: { buildingId_year_month: { buildingId: b.id, year, month } } });
    const { priceKey, withPowerFee } = commonElectricityMethod(key);
    const price = (await tariff(priceKey))?.electricityMicro ?? null;
    const fee = withPowerFee ? (split?.commonPowerFeeNetMilli ?? 0) : 0;
    const appEl = split?.commonKwh != null && price !== null && area ? (split.commonKwh * price) / 1e6 / area + fee / 1000 / area : null;
    const sheetEl = await sheetRow(ELECTRICITY_SHEET, "Elektra", "Bendra elektra be PVM", header);
    console.log("BENDRA ELEKTRA");
    console.log(`  butai ${split?.apartmentsKwh ?? "—"} kWh, bendros ${split?.commonKwh ?? "—"} kWh (${split ? (split.note ?? "be pastabos") : "padalijimo nėra"})`);
    console.log(`  kaina ${dec(price === null ? null : price / 1e6, 3)} €/kWh iš ${ymOf(priceKey).year}-${String(ymOf(priceKey).month).padStart(2, "0")}` +
      (withPowerFee ? `, dedamoji ${eur(split?.commonPowerFeeNetMilli)} €` : ", be dedamosios (iki 2026-10)"));
    console.log(`  programa: ${dec(appEl)} €/m²; įrašyta tarifuose: ${dec(t?.commonElectricityMicro == null ? null : t.commonElectricityMicro / 1e6)}`);
    console.log(`  „Elektra“ lapo 26 eil.: ${typeof sheetEl === "number" ? dec(sheetEl) : sheetEl}\n`);

    // ---------- Common heating ----------
    const mg = await prisma.supplierInvoice.findUnique({
      where: { buildingId_supplier_year_month_buyer_docKey: { buildingId: b.id, supplier: "MIESTO_GIJOS", year, month, buyer: "", docKey: "" } },
    });
    const utilities = await prisma.company.findFirst({ where: { organizationId: b.organizationId, OR: [{ buildingId: null }, { buildingId: b.id }] }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] });
    const invoices = await prisma.invoice.findMany({
      where: { buildingId: b.id, companyId: utilities?.id, year, month },
      select: { status: true, source: true, unitId: true, unit: { select: { number: true, projectNumber: true, issueInvoice: true, invoiceFromYear: true, invoiceFromMonth: true, invoiceToYear: true, invoiceToMonth: true } }, lines: { select: { service: true, name: true, sumMilli: true } } },
    });
    const isHeating = (l: { service: string | null; name: string }) =>
      l.service === "HEATING" || (/šild|sild/i.test(l.name) && !/bendr/i.test(l.name));
    const counted = invoices.filter((i) => i.status !== "DRAFT" && invoicedFor(i.unit, year, month));
    const unmarked = invoices.filter((i) => !invoicedFor(i.unit, year, month));
    if (unmarked.length) console.log(`  (neskaičiuojamos – butas be „Rašoma sąskaita“ tą mėnesį: ${unmarked.map((i) => i.unit.number).join(", ")})`);
    const marked = await prisma.unit.count({ where: { buildingId: b.id, issueInvoice: true } });
    const byName = new Map<string, { n: number; milli: number }>();
    for (const i of counted) for (const l of i.lines.filter(isHeating)) {
      const s = byName.get(l.name) ?? { n: 0, milli: 0 };
      byName.set(l.name, { n: s.n + 1, milli: s.milli + l.sumMilli });
    }
    const apartments = [...byName.values()].reduce((s, x) => s + x.milli, 0);
    const statuses = new Map<string, number>();
    for (const i of invoices) statuses.set(`${i.status}/${i.source}`, (statuses.get(`${i.status}/${i.source}`) ?? 0) + 1);
    const appHeat = mg && area ? (mg.netMilli - apartments) / 1000 / area : null;
    const vst = await sheetRow(KMN_SHEET, "KMN", "VST", header);
    console.log("BENDRAS ŠILDYMAS");
    console.log(`  Miesto gijos (Tiekėjai): ${mg ? `be PVM ${eur(mg.netMilli)} €, su PVM ${eur(mg.totalMilli)} €, nr. ${mg.number ?? "—"}${mg.note ? ` (${mg.note})` : ""}` : "sąskaitos nėra"}`);
    console.log(`  KMN lapo VST (senoji sistema): ${typeof vst === "number" ? `${vst.toFixed(2).replace(".", ",")} € su PVM → ${(vst / 1.21).toFixed(2).replace(".", ",")} € be PVM` : vst}`);
    console.log(`  butų sąskaitos: ${invoices.length} (${[...statuses].map(([k, v]) => `${k} ${v}`).join(", ") || "—"}); skaičiuojamos ${counted.length}; butų su „Rašoma sąskaita“: ${marked}`);
    for (const [name, s] of byName) console.log(`    „${name}“: ${s.n} eil., ${eur(s.milli)} €`);
    console.log(`  butų šildymas iš viso: ${eur(apartments)} €`);
    const bySource = new Map<string, number>();
    for (const i of counted) bySource.set(i.source, (bySource.get(i.source) ?? 0) + i.lines.filter(isHeating).reduce((s, l) => s + l.sumMilli, 0));
    console.log(`  pagal šaltinį: ${[...bySource].map(([k, v]) => `${k} ${eur(v)} €`).join(", ")}`);
    const noHeat = counted.filter((i) => !i.lines.some(isHeating));
    for (const i of noHeat) {
      console.log(`  be šildymo eilutės, butas ${i.unit.number}${i.unit.projectNumber ? ` (projektinis ${i.unit.projectNumber})` : ""} (${i.status}/${i.source}): ${i.lines.map((l) => l.name).join("; ") || "eilučių nėra"}`);
      // The same unit's heating in other months, to see what is missing.
      const other = await prisma.invoice.findMany({
        where: { unitId: i.unitId, NOT: { year, month } },
        orderBy: [{ year: "desc" }, { month: "desc" }],
        take: 4,
        select: { year: true, month: true, source: true, lines: { select: { service: true, name: true, sumMilli: true } } },
      });
      for (const o of other) {
        const h = o.lines.filter(isHeating).reduce((sum, l) => sum + l.sumMilli, 0);
        console.log(`      ${o.year}-${String(o.month).padStart(2, "0")} (${o.source}): šildymas ${eur(h)} €`);
      }
    }
    const withInvoice = new Set(invoices.map((i) => i.unitId));
    const missing = (
      await prisma.unit.findMany({
        where: { buildingId: b.id, issueInvoice: true, id: { notIn: [...withInvoice] } },
        select: { number: true, projectNumber: true, issueInvoice: true, invoiceFromYear: true, invoiceFromMonth: true, invoiceToYear: true, invoiceToMonth: true },
      })
    ).filter((u) => invoicedFor(u, year, month));
    if (missing.length) console.log(`  pažymėti „Rašoma sąskaita“, bet sąskaitos už ${header} nėra: ${missing.map((u) => u.projectNumber ?? u.number).join(", ")}`);
    console.log(`  programa: (${eur(mg?.netMilli)} − ${eur(apartments)}) ÷ ${area ?? "—"} = ${dec(appHeat)} €/m²; įrašyta tarifuose: ${dec(t?.commonHeatingMicro == null ? null : t.commonHeatingMicro / 1e6)}`);
    if (typeof vst === "number" && area) {
      console.log(`  senuoju būdu (KMN VST ÷ 1,21 − butų šildymas): ${dec((vst / 1.21 - apartments / 1000) / area)} €/m²`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
