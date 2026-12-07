/**
 * Sets a building up from a project of the komunalinių sąskaitų sistema: its
 * units (with owners, e-mails and invoice lines) and the company that bills
 * them there. Made for Fontanų Namai, billed by UAB Romvista (old project
 * „Romvista E47“): a company of its own, separate from Monopolio Namai's UAB
 * Romvista — its own details, FON series, units and debts.
 *
 *   npm run import:units -- --legacy-db /app/import/app.db --legacy-project romvista \
 *     --building "Fontanų Namai" [--tariffs-from "Monopolio Namai"] [--apply]
 *
 * Without --apply nothing is written: it shows what would be done.
 *
 * - The building is found by name (any case); if there is none, it is created
 *   (--address, --city Vilnius).
 * - The company (--company, default „UAB Romvista“) is created for this
 *   building only if it has none: legal details and bank accounts from the
 *   organisation's company of the same name, series FON (21 % PVM), the
 *   Romvista E47 logo, contact e-mail ramune@fontanunamai.lt.
 * - Units are matched by the old apartment (or Projektinis nr.); new ones are
 *   created, existing ones updated. Their invoice lines are replaced by the old
 *   ones; water, heating and the meter fee take the building's monthly tariffs.
 * - --tariffs-from copies cold water, hot water, heating and meter fee prices
 *   of every month from that building; a price already set is never changed.
 */
import { PrismaClient, type Prisma, type UnitOccupancyStatus } from "@prisma/client";
import { readLegacyDb } from "../src/lib/billing-import/legacy-db";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

const STATUS: Record<string, UnitOccupancyStatus> = { NUOMOJAMAS: "RENTED", PARDUOTAS: "SOLD", PARDUODAMAS: "VACANT" };

function serviceOf(name: string) {
  const n = name.toLowerCase();
  if (n.includes("galios")) return "POWER_FEE" as const;
  if (n.includes("elektr")) return "ELECTRICITY" as const;
  if (n.includes("karšt") || n.includes("karst")) return "HOT_WATER" as const;
  if (n.includes("šalt") || n.includes("salt")) return "COLD_WATER" as const;
  if (n.includes("skaitikl") || n.includes("skaitlik")) return "METER_FEE" as const;
  if (n.includes("šild") || n.includes("sild")) return "HEATING" as const;
  if (n.includes("administr")) return "ADMINISTRATION" as const;
  return "OTHER" as const;
}
/** Priced by the building's monthly tariffs (copied from Monopolio Namai). */
const FROM_TARIFFS = new Set(["HOT_WATER", "COLD_WATER", "HEATING", "METER_FEE"]);

/** „D1-51“ → 5 (the floor is the first digit after the dash), else 0. */
const floorOf = (code: string) => {
  const m = /-(\d)/.exec(code);
  return m ? Number(m[1]) : 0;
};
const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();

async function main() {
  const legacyPath = arg("legacy-db");
  const legacyProject = arg("legacy-project") ?? "romvista";
  const buildingName = arg("building");
  const companyName = arg("company") ?? "UAB Romvista";
  const tariffsFrom = arg("tariffs-from");
  const apply = process.argv.includes("--apply");
  if (!legacyPath || !buildingName) {
    console.error(
      'Naudojimas: --legacy-db <app.db> [--legacy-project romvista] --building "<objektas>" [--company "UAB Romvista"] [--tariffs-from "<objektas>"] [--address …] [--city Vilnius] [--apply]'
    );
    process.exit(1);
  }

  const legacy = readLegacyDb(legacyPath, legacyProject);
  console.log(`Sena sistema: „${legacy.project.name}“ — ${legacy.apartments.length} butai, ${legacy.serviceLines.length} eilutės.`);

  const prisma = new PrismaClient();
  try {
    const all = await prisma.building.findMany({ select: { id: true, name: true, organizationId: true } });
    const find = (name: string) => all.filter((b) => fold(b.name) === fold(name));
    const source = tariffsFrom ? find(tariffsFrom) : [];
    if (tariffsFrom && source.length !== 1) {
      console.error(`Rasta ${source.length} objektų „${tariffsFrom}“ — reikia lygiai vieno.`);
      process.exit(1);
    }
    let building = find(buildingName)[0] ?? null;
    const organizationId =
      building?.organizationId ??
      source[0]?.organizationId ??
      (await (async () => {
        const orgs = await prisma.organization.findMany({ select: { id: true } });
        if (orgs.length !== 1) {
          console.error(`Objekto „${buildingName}“ nėra, o organizacijų ${orgs.length} — nurodykite --tariffs-from objektą tos pačios organizacijos.`);
          process.exit(1);
        }
        return orgs[0].id;
      })());
    if (!building) {
      console.log(`Objektas „${buildingName}“ bus sukurtas.`);
      if (apply) {
        building = await prisma.building.create({
          data: { organizationId, name: buildingName, address: arg("address") ?? buildingName, city: arg("city") ?? "Vilnius" },
          select: { id: true, name: true, organizationId: true },
        });
      }
    } else {
      console.log(`Objektas: „${building.name}“.`);
    }

    // ---------- Company ----------
    const own = building
      ? await prisma.company.findFirst({ where: { organizationId, buildingId: building.id, name: companyName } })
      : null;
    if (own) {
      console.log(`Įmonė: ${own.name} (jau yra šiam objektui, nekeičiama).`);
    } else {
      const template = await prisma.company.findFirst({ where: { organizationId, name: companyName }, orderBy: { createdAt: "asc" } });
      const data = {
        organizationId,
        name: companyName,
        sortOrder: 0,
        legalCode: template?.legalCode ?? "302979575",
        vatCode: template?.vatCode ?? "LT100007491414",
        address: template?.address ?? null,
        email: "ramune@fontanunamai.lt",
        senderEmail: template?.senderEmail ?? "saskaitos@romvista.lt",
        bankAccount: template?.bankAccount ?? "AB Luminor bankas LT06 2140 0300 0296 6575",
        ibans: template?.ibans ?? [],
        logoUrl: "/invoice/romvista-e47-logo.svg",
        filePrefix: "SF ROM",
        seriesRented: "FON",
        seriesSold: "FON",
        vatRented: 21,
        vatSold: 21,
      };
      console.log(
        `Įmonė ${companyName} bus sukurta šiam objektui: įm. k. ${data.legalCode}, PVM ${data.vatCode}, serija FON, 21 % PVM, ` +
          `kontaktai ${data.email}, siunčiama iš ${data.senderEmail}${template ? ` (rekvizitai iš ${template.name})` : ""}.`
      );
      if (apply && building) await prisma.company.create({ data: { ...data, buildingId: building.id } });
    }

    // ---------- Units ----------
    const existing = building ? await prisma.unit.findMany({ where: { buildingId: building.id } }) : [];
    const byLegacy = new Map(existing.filter((u) => u.legacyApartmentId !== null).map((u) => [u.legacyApartmentId!, u]));
    const byCode = new Map(existing.filter((u) => u.projectNumber).map((u) => [u.projectNumber!.toUpperCase(), u]));
    const numbers = new Set(existing.map((u) => u.number));
    const lines = new Map<number, typeof legacy.serviceLines>();
    for (const l of legacy.serviceLines) lines.set(l.apartmentId, [...(lines.get(l.apartmentId) ?? []), l]);

    let created = 0;
    let updated = 0;
    const apartments = [...legacy.apartments].sort((a, b) => a.code.localeCompare(b.code, "lt", { numeric: true }));
    for (const a of apartments) {
      const unit = byLegacy.get(a.id) ?? byCode.get(a.code);
      const company = !!a.client?.companyCode;
      const fields = {
        projectNumber: a.code,
        area: a.area ?? 0,
        occupancyStatus: STATUS[a.status] ?? "VACANT",
        issueInvoice: a.issueInvoice,
        addressNumber: a.addressNumber,
        registryNumber: a.registryNumber,
        uniqueNumber: a.uniqueNumber,
        invoiceEmail: a.invoiceEmail,
        bccEmails: a.bccEmails,
        legacyApartmentId: a.id,
        ownerName: a.client?.name ?? null,
        ownerType: company ? ("COMPANY" as const) : ("INDIVIDUAL" as const),
        ownerCompanyCode: a.client?.companyCode ?? null,
        ownerVatCode: a.client?.vatCode ?? null,
        ownerAddress: a.client?.address ?? null,
      } satisfies Prisma.UnitUncheckedUpdateInput;
      const serviceLines = (lines.get(a.id) ?? []).map((l) => {
        const service = serviceOf(l.name);
        const tariff = FROM_TARIFFS.has(service);
        return {
          sortOrder: l.sortOrder,
          active: l.active,
          name: l.name,
          unitLabel: l.unit,
          service,
          kind: tariff ? ("COMMON" as const) : l.kind.toUpperCase() === "BENDRAS" ? ("COMMON" as const) : ("INDIVIDUAL" as const),
          quantity: service === "METER_FEE" ? (l.quantity ?? 1) : tariff ? null : l.quantity,
          priceMicro: tariff || l.priceMilli === null ? null : l.priceMilli * 1000,
        };
      });
      const label = `${a.code}${a.addressNumber ? ` (nr. ${a.addressNumber})` : ""}`;
      console.log(
        `  ${unit ? "atnaujinamas" : "naujas"} ${label.padEnd(18)} ${String(fields.area).padStart(6)} m²  ${fields.occupancyStatus.padEnd(6)} ` +
          `${fields.issueInvoice ? "rašoma" : "nerašoma"}  ${fields.ownerName ?? "—"}  [${serviceLines.map((l) => l.name).join("; ") || "be eilučių"}]`
      );
      if (!apply || !building) {
        if (unit) updated++;
        else created++;
        continue;
      }
      let id: string;
      if (unit) {
        await prisma.unit.update({ where: { id: unit.id }, data: fields });
        id = unit.id;
        updated++;
      } else {
        let number = a.addressNumber ?? a.code;
        if (numbers.has(number)) number = a.code;
        numbers.add(number);
        id = (
          await prisma.unit.create({
            data: { ...fields, buildingId: building.id, number, floor: floorOf(a.code), type: /^K/i.test(a.code) ? "COMMERCIAL" : "RESIDENTIAL" },
          })
        ).id;
        created++;
      }
      await prisma.unitServiceLine.deleteMany({ where: { unitId: id } });
      await prisma.unitServiceLine.createMany({ data: serviceLines.map((l) => ({ ...l, unitId: id })) });
    }
    console.log(`Butai: nauji ${created}, atnaujinti ${updated}.`);

    // ---------- Tariffs ----------
    if (source[0]) {
      const from = await prisma.tariffMonth.findMany({ where: { buildingId: source[0].id }, orderBy: [{ year: "asc" }, { month: "asc" }] });
      const mine = new Map(
        (building ? await prisma.tariffMonth.findMany({ where: { buildingId: building.id } }) : []).map((t) => [`${t.year}-${t.month}`, t])
      );
      const KEYS = ["coldWaterMicro", "hotWaterMicro", "heatingMicro", "meterFeeMicro"] as const;
      let months = 0;
      for (const t of from) {
        const have = mine.get(`${t.year}-${t.month}`);
        const data: Partial<Record<(typeof KEYS)[number], number>> = {};
        for (const k of KEYS) if (t[k] !== null && (have?.[k] ?? null) === null) data[k] = t[k]!;
        if (Object.keys(data).length === 0) continue;
        months++;
        if (apply && building) {
          await prisma.tariffMonth.upsert({
            where: { buildingId_year_month: { buildingId: building.id, year: t.year, month: t.month } },
            create: { buildingId: building.id, year: t.year, month: t.month, ...data, note: `Iš ${source[0].name}` },
            update: data,
          });
        }
      }
      console.log(`Tarifai iš „${source[0].name}“ (šaltas, karštas vanduo, šildymas, skaitiklio mokestis): ${months} mėn.`);
    }

    if (apply && building) {
      await prisma.auditLog.create({
        data: {
          organizationId,
          actorName: "import:units",
          action: "unit.import",
          entityType: "building",
          entityId: building.id,
          summary: `${building.name}: butai iš „${legacy.project.name}“ — nauji ${created}, atnaujinti ${updated}`,
        },
      });
    }
    console.log(apply ? "\nĮrašyta." : "\nNieko neįrašyta — paleiskite su --apply.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
