/**
 * Sets up the utilities invoices of commercial premises written by a company that
 * writes only for ticked units (UAB E47 in Fontanų): the company's own lines
 * (its catalogue; flats ticked to it keep the main company's lines) and the
 * premises' settings.
 *
 *   npm run setup:commercial -- --building "Fontanų Namai" --company "E47" \
 *     --units "K-Kirpykla,K-Parduotuvė,K-Ūkio prekės,K-Picerija,K-BEK" [--apply]
 *
 * The catalogue is created only when the company has none. Each premises gets
 * the lines (switches in its settings, which can be turned off there), the
 * company ticked under „Sąskaitą rašo“, type „Komercinė“ and „Rašoma sąskaita“.
 * The price of „Administravimo paslaugos“ is set per premises in its settings
 * (kaina, €/m²). Without --apply nothing is written.
 */
import { PrismaClient, type BillingService, type ServiceBasis } from "@prisma/client";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
};
const apply = process.argv.includes("--apply");
const norm = (k: string) => k.normalize("NFD").replace(/\p{M}/gu, "").trim().toUpperCase().replace(/\s+/g, "-");

type Line = {
  service: BillingService;
  name: string;
  unitLabel: string;
  basis: ServiceBasis;
  priceMicro?: number;
  priceDecimals?: number;
  factor?: number;
  priceTariff?: string;
  fromHeatInvoice?: boolean;
};

const LINES: Line[] = [
  { service: "ADMINISTRATION", name: "Administravimo paslaugos", unitLabel: "m²", basis: "AREA", priceDecimals: 4 },
  { service: "COLD_WATER", name: "Šaltas vanduo", unitLabel: "m³", basis: "CONSUMPTION" },
  // Hot water at the cold water price; its heat (m³ × 51 kWh) at the Miesto gijos heat price.
  { service: "HOT_WATER", name: "Vandens kiekis karštam vandeniui ruošti", unitLabel: "m³", basis: "CONSUMPTION", priceTariff: "coldWaterMicro" },
  { service: "HOT_WATER_HEAT", name: "Priskirtas šilumos kiekis karštam vandeniui ruošti", unitLabel: "kWh", basis: "CONSUMPTION", factor: 51, priceDecimals: 4 },
  { service: "METER_FEE", name: "Skaitiklio mokestis", unitLabel: "vnt", basis: "MONTHLY", priceMicro: 2_000_000 },
  { service: "ELECTRICITY", name: "Elektra", unitLabel: "kWh", basis: "CONSUMPTION", priceDecimals: 4 },
  { service: "HEATING", name: "Patalpoms šildyti suvartotas šilumos kiekis", unitLabel: "kWh", basis: "CONSUMPTION", fromHeatInvoice: true, priceDecimals: 4 },
  {
    service: "COMMON_HEATING",
    name: "Priskirtas šilumos kiekis pastato bendr. reikmėms",
    unitLabel: "kWh",
    basis: "CONSUMPTION",
    fromHeatInvoice: true,
    priceTariff: "heatingMicro",
    priceDecimals: 4,
  },
];

async function main() {
  const buildingName = arg("building");
  const companyName = arg("company");
  const unitNames = (arg("units") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!buildingName || !companyName || unitNames.length === 0) {
    console.error('Naudojimas: --building "<objektas>" --company "E47" --units "K-Kirpykla,K-Picerija" [--apply]');
    process.exit(1);
  }
  const prisma = new PrismaClient();
  try {
    const building = await prisma.building.findFirst({ where: { name: buildingName } });
    if (!building) throw new Error(`Objektas „${buildingName}“ nerastas`);
    const companies = await prisma.company.findMany({
      where: { organizationId: building.organizationId, OR: [{ buildingId: null }, { buildingId: building.id }], name: { contains: companyName, mode: "insensitive" } },
      select: { id: true, name: true, utilitiesRentedOnly: true, _count: { select: { services: true } } },
    });
    if (companies.length !== 1) throw new Error(`Įmonė „${companyName}“: rasta ${companies.length} (${companies.map((c) => c.name).join(", ")})`);
    const company = companies[0];
    console.log(`Objektas: ${building.name}; įmonė: ${company.name}${company.utilitiesRentedOnly ? " (tik pažymėtiems butams)" : ""}`);
    if (!company.utilitiesRentedOnly) console.warn("! Įmonė rašo visiems butams — eilutės bus taikomos visiems jos butams.");

    const units = await prisma.unit.findMany({
      where: { buildingId: building.id },
      select: { id: true, number: true, projectNumber: true, type: true, issueInvoice: true, invoiceCompanyIds: true, serviceLines: { select: { service: true, active: true } } },
    });
    const byName = new Map(units.flatMap((u) => [[norm(u.number), u], ...(u.projectNumber ? [[norm(u.projectNumber), u] as const] : [])]));
    const targets = unitNames.map((n) => {
      const u = byName.get(norm(n));
      if (!u) throw new Error(`Patalpa „${n}“ nerasta`);
      return u;
    });

    if (company._count.services > 0) console.log(`Įmonės eilutės jau yra (${company._count.services}) — nekeičiamos.`);
    else {
      console.log("Įmonės eilutės (bus sukurtos):");
      for (const l of LINES) console.log(`  ${l.name}, ${l.unitLabel}${l.priceMicro ? `, ${l.priceMicro / 1e6} €` : ""}${l.factor ? `, × ${l.factor}` : ""}${l.fromHeatInvoice ? ", iš Miesto gijų sąskaitos" : ""}`);
      if (apply) {
        await prisma.companyService.createMany({
          data: LINES.map((l, i) => ({
            companyId: company.id,
            sortOrder: i,
            scope: "UNIT_LINE",
            service: l.service,
            name: l.name,
            unitLabel: l.unitLabel,
            basis: l.basis,
            priceMicro: l.priceMicro ?? null,
            priceDecimals: l.priceDecimals ?? 2,
            factor: l.factor ?? null,
            priceTariff: l.priceTariff ?? null,
            fromHeatInvoice: l.fromHeatInvoice ?? false,
          })),
        });
      }
    }

    for (const u of targets) {
      const label = u.projectNumber ?? u.number;
      const changes: string[] = [];
      if (u.type !== "COMMERCIAL") changes.push("tipas Komercinė");
      if (!u.issueInvoice) changes.push("rašoma sąskaita");
      if (!(u.invoiceCompanyIds.length === 1 && u.invoiceCompanyIds[0] === company.id)) changes.push(`sąskaitą rašo ${company.name}`);
      const active = new Set(u.serviceLines.filter((l) => l.active).map((l) => l.service));
      const inactive = new Set(u.serviceLines.filter((l) => !l.active).map((l) => l.service));
      const missing = LINES.filter((l) => !active.has(l.service));
      if (missing.length) changes.push(`eilutės: ${missing.map((l) => l.name).join(", ")}`);
      console.log(`${label}: ${changes.length ? changes.join("; ") : "jau nustatyta"}`);
      if (!apply || !changes.length) continue;
      await prisma.unit.update({ where: { id: u.id }, data: { type: "COMMERCIAL", issueInvoice: true, invoiceCompanyIds: [company.id] } });
      for (const l of missing) {
        if (inactive.has(l.service)) await prisma.unitServiceLine.updateMany({ where: { unitId: u.id, service: l.service }, data: { active: true } });
        else
          await prisma.unitServiceLine.create({
            data:
              l.basis === "CONSUMPTION"
                ? { unitId: u.id, service: l.service, name: l.name, unitLabel: l.unitLabel, kind: "COMMON", sortOrder: LINES.indexOf(l) }
                : { unitId: u.id, service: l.service, name: l.name, unitLabel: l.unitLabel, kind: "INDIVIDUAL", quantity: 1, sortOrder: LINES.indexOf(l) },
          });
      }
    }
    if (apply) {
      await prisma.auditLog.create({
        data: {
          organizationId: building.organizationId,
          actorName: "Importo skriptas",
          action: "setup.commercial",
          entityType: "building",
          entityId: building.id,
          summary: `Komercinių patalpų sąskaitos (${company.name}) „${building.name}“: ${targets.map((u) => u.projectNumber ?? u.number).join(", ")}`,
        },
      });
    }
    console.log(apply ? "Įrašyta." : "\nNieko neįrašyta (bandomasis paleidimas). Įrašyti: pridėkite --apply");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
