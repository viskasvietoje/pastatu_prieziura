/**
 * Sets a building up from a project of the komunalinių sąskaitų sistema: its
 * units (with owners, e-mails and invoice lines) and the company that bills
 * them there. Made for Fontanų Namai, billed by UAB Romvista (old project
 * „Romvista E47“): a company of its own, separate from Monopolio Namai's UAB
 * Romvista — its own details, FON series, units and debts.
 *
 *   npm run import:units -- --legacy-db /app/import/app.db --legacy-project romvista \
 *     --building "Fontanų Namai" [--tariffs-from "Monopolio Namai"] [--no-finance] [--update-units] [--apply]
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
 *   created with their invoice lines from the old ones (which services the
 *   unit has; prices come from the company's lines) and electricity not
 *   followed. Units already here are left as they are, unless --update-units
 *   (then their details and invoice lines are replaced by the old ones).
 * - A company without invoice lines gets Romvista E47's: administration
 *   0,22 €/m², meter fee 1,75 €, parking 4,13 € (units with a parking space),
 *   hot water 2,05 €/m³, cold water at the monthly tariff (Vilniaus vandenys).
 * - The old invoices (with lines and numbers), payments and the debt before
 *   the first invoice (its „Pradinė skola“) as an opening balance come along
 *   too (--no-finance: not); a re-run replaces what an earlier one imported.
 * - --tariffs-from copies cold water, hot water, heating and meter fee prices
 *   of every month from that building; a price already set is never changed.
 */
import { PrismaClient, type Prisma, type UnitOccupancyStatus } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { readLegacyDb, yearMonthOf } from "../src/lib/billing-import/legacy-db";
import { driveFileId } from "../src/lib/storage/drive";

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
  if (n.includes("parkavim")) return "PARKING" as const;
  return "OTHER" as const;
}
const METERED = new Set(["HOT_WATER", "COLD_WATER", "HEATING", "ELECTRICITY"]);

/**
 * The company's invoice lines, in this order (Romvista E47 prices): every unit
 * pays administration by area and the meter fee; water by the readings — hot
 * at a fixed 2,05 €/m³, cold at Vilniaus vandenys' monthly tariff; parking only
 * where the unit has a parking space ticked.
 */
const CATALOGUE = [
  { service: "ADMINISTRATION", name: "Administravimo paslaugos", unitLabel: "m²", basis: "AREA", scope: "ALL", priceMicro: 220_000 },
  { service: "PARKING", name: "Parkavimo vietos priežiūra", unitLabel: "vnt", basis: "MONTHLY", scope: "UNIT_LINE", priceMicro: 4_130_000 },
  { service: "COLD_WATER", name: "Šaltas vanduo", unitLabel: "m³", basis: "CONSUMPTION", scope: "UNIT_LINE", priceMicro: null },
  { service: "HOT_WATER", name: "Vandens kiekis karštam vandeniui ruošti", unitLabel: "m³", basis: "CONSUMPTION", scope: "UNIT_LINE", priceMicro: 2_050_000 },
  { service: "METER_FEE", name: "Skaitiklio mokestis", unitLabel: "vnt", basis: "MONTHLY", scope: "ALL", priceMicro: 1_750_000 },
] as const;

/** A legacy date as the day it was in Vilnius. */
function dayOf(d: Date) {
  const s = new Date(d.getTime() + 12 * 3600 * 1000);
  return new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate()));
}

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
  const withFinance = !process.argv.includes("--no-finance");
  const updateUnits = process.argv.includes("--update-units");
  if (!legacyPath || !buildingName) {
    console.error(
      'Naudojimas: --legacy-db <app.db> [--legacy-project romvista] --building "<objektas>" [--company "UAB Romvista"] [--tariffs-from "<objektas>"] [--no-finance] [--update-units] [--address …] [--city Vilnius] [--apply]'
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
    let companyId = own?.id ?? null;
    if (own) {
      console.log(`Įmonė: ${own.name} (jau yra šiam objektui, rekvizitai nekeičiami).`);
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
      if (apply && building) companyId = (await prisma.company.create({ data: { ...data, buildingId: building.id } })).id;
    }
    const hasLines = companyId ? (await prisma.companyService.count({ where: { companyId } })) > 0 : false;
    if (hasLines) {
      console.log("Sąskaitos eilutės: jau nustatytos, nekeičiamos.");
    } else {
      console.log(
        "Sąskaitos eilutės: " +
          CATALOGUE.map((c) => `${c.name} ${c.priceMicro === null ? "(mėnesio tarifas)" : `${(c.priceMicro / 1e6).toFixed(2)} €`}`).join("; ")
      );
      if (apply && companyId) {
        await prisma.companyService.createMany({
          data: CATALOGUE.map((c, i) => ({ ...c, companyId: companyId!, sortOrder: i + 1, priceDecimals: 2 })),
        });
      }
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
    let kept = 0;
    /** Old apartment → unit id (a placeholder in a dry run for units not created yet). */
    const unitIdOf = new Map<number, string>();
    const codeOf = new Map<number, string>(legacy.apartments.map((a) => [a.id, a.code]));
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
      // Which services the unit has; their prices are the company's (an unknown line keeps its own).
      const serviceLines = (lines.get(a.id) ?? []).map((l) => {
        const service = serviceOf(l.name);
        const metered = METERED.has(service);
        return {
          sortOrder: l.sortOrder,
          active: l.active,
          name: l.name,
          unitLabel: l.unit,
          service,
          kind: metered ? ("COMMON" as const) : ("INDIVIDUAL" as const),
          quantity: metered ? null : service === "ADMINISTRATION" ? l.quantity : (l.quantity ?? 1),
          priceMicro: service !== "OTHER" || l.priceMilli === null ? null : l.priceMilli * 1000,
        };
      });
      const label = `${a.code}${a.addressNumber ? ` (nr. ${a.addressNumber})` : ""}`;
      unitIdOf.set(a.id, unit?.id ?? `new:${a.id}`);
      if (unit && !updateUnits) {
        kept++;
        continue;
      }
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
            data: {
              ...fields,
              buildingId: building.id,
              number,
              floor: floorOf(a.code),
              type: /^K/i.test(a.code) ? "COMMERCIAL" : "RESIDENTIAL",
              trackElectricity: false,
            },
          })
        ).id;
        created++;
      }
      unitIdOf.set(a.id, id);
      await prisma.unitServiceLine.deleteMany({ where: { unitId: id } });
      await prisma.unitServiceLine.createMany({ data: serviceLines.map((l) => ({ ...l, unitId: id })) });
    }
    console.log(
      `Butai: nauji ${created}, atnaujinti ${updated}` +
        (kept ? `, jau esantys ${kept} nekeičiami (jų duomenis ir eilutes iš senos sistemos perrašytų --update-units)` : "") +
        "."
    );

    // ---------- Invoices, payments and debts (unless --no-finance) ----------
    const companyRow = building ? await prisma.company.findFirst({ where: { organizationId, buildingId: building.id, name: companyName } }) : null;
    // History brought by import:billing (the ledger sheet with the old app's documents) is not replaced here.
    const fromSheet =
      building && companyRow
        ? (await prisma.invoice.count({ where: { buildingId: building.id, companyId: companyRow.id, source: "SHEETS" } })) +
          (await prisma.payment.count({ where: { buildingId: building.id, companyId: companyRow.id, source: "SHEETS" } }))
        : 0;
    if (withFinance && fromSheet) {
      console.log("Finansai: istorija jau perkelta iš lapo (import:billing) — nekeičiama; atnaujinkite ją pakartodami import:billing.");
    }
    if (withFinance && !fromSheet) {
      const invoices: Prisma.InvoiceCreateManyInput[] = [];
      const invoiceLines: Prisma.InvoiceLineCreateManyInput[] = [];
      const payments: Prisma.PaymentCreateManyInput[] = [];
      const adjustments: Prisma.LedgerAdjustmentCreateManyInput[] = [];
      const invoiceIdOf = new Map<number, string>();
      const cid = companyRow?.id ?? "(nauja)";
      const bid = building?.id ?? "(naujas)";
      const issued = legacy.invoices.filter((i) => i.status !== "JUODRASTIS").sort((a, b) => +a.issueDate - +b.issueDate);
      for (const inv of issued) {
        const unitId = unitIdOf.get(inv.apartmentId);
        if (!unitId) {
          console.log(`  Sąskaita ${inv.number}: butas nerastas — praleidžiama.`);
          continue;
        }
        const id = randomUUID();
        invoiceIdOf.set(inv.id, id);
        const { year, month } = yearMonthOf(inv.period);
        const n = /^\s*([A-ZĄČĘĖĮŠŲŪŽ0-9]*?[A-ZĄČĘĖĮŠŲŪŽ])[\s-]*(\d+)\s*$/i.exec(inv.number);
        invoices.push({
          id,
          buildingId: bid,
          companyId: cid,
          unitId,
          year,
          month,
          series: n ? n[1].toUpperCase() : null,
          number: n ? Number(n[2]) : null,
          issueDate: inv.issueDate,
          dueDate: inv.dueDate,
          vatRate: inv.totalMilli ? Math.round((inv.vatMilli / inv.totalMilli) * 100) : 21,
          totalMilli: inv.totalMilli,
          vatMilli: inv.vatMilli,
          grandTotalMilli: inv.grandTotalMilli,
          openingBalanceMilli: inv.openingBalanceMilli,
          payableMilli: inv.payableMilli,
          status: inv.sentAt ? "SENT" : "ISSUED",
          source: "LEGACY_APP",
          pdfKey: driveFileId(inv.pdfUrl) ? inv.pdfUrl : null,
          sentAt: inv.sentAt,
          sentTo: inv.sentTo,
          legacyId: inv.id,
        });
        for (const l of inv.lines) {
          invoiceLines.push({
            invoiceId: id,
            sortOrder: l.sortOrder,
            name: l.name,
            unitLabel: l.unit,
            service: serviceOf(l.name),
            quantity: l.quantity,
            priceMicro: l.priceMilli === null ? null : l.priceMilli * 1000,
            sumMilli: l.sumMilli,
            note: l.note,
          });
        }
      }
      for (const p of legacy.payments) {
        const unitId = p.apartmentId !== null ? (unitIdOf.get(p.apartmentId) ?? null) : null;
        payments.push({
          buildingId: bid,
          companyId: cid,
          unitId,
          invoiceId: p.invoiceId !== null ? (invoiceIdOf.get(p.invoiceId) ?? null) : null,
          date: dayOf(p.date),
          amountMilli: p.amountMilli,
          payer: p.payer,
          purpose: p.purpose,
          source: "LEGACY_APP",
          verified: p.verified,
          dedupeKey: `legacy:${legacy.project.id}:${p.id}`,
          legacyId: p.id,
        });
      }
      // The debt before the first invoice: what the old app showed on it as „Pradinė skola“
      // (read from the C/D Korpusas sheet), less payments already counted in it.
      const cents = (m: number) => Math.round(m / 10) * 10;
      const firstOf = new Map<string, (typeof invoices)[number]>();
      for (const i of invoices) if (!firstOf.has(i.unitId!)) firstOf.set(i.unitId!, i);
      const mismatches: string[] = [];
      for (const [unitId, first] of firstOf) {
        const issuedAt = first.issueDate as Date;
        const before = payments.filter((p) => p.unitId === unitId && (p.date as Date) < dayOf(issuedAt)).reduce((s, p) => s + p.amountMilli, 0);
        const opening = (first.openingBalanceMilli ?? 0) + before;
        if (opening !== 0) {
          adjustments.push({
            buildingId: bid,
            companyId: cid,
            unitId,
            date: new Date(Date.UTC(first.year, first.month - 1, 1)),
            amountMilli: opening,
            reason: "Pradinis likutis (senos sistemos skola prieš pirmą sąskaitą)",
            imported: true,
          });
        }
        // Each later invoice's „Pradinė skola“ against what the imported history gives.
        const mine = invoices.filter((i) => i.unitId === unitId);
        for (const inv of mine.slice(1)) {
          const at = dayOf(inv.issueDate as Date);
          const billed = mine.filter((i) => (i.issueDate as Date) < (inv.issueDate as Date)).reduce((s, i) => s + cents(i.grandTotalMilli ?? 0), 0);
          const paid = payments.filter((p) => p.unitId === unitId && (p.date as Date) < at).reduce((s, p) => s + p.amountMilli, 0);
          const computed = opening + billed - paid;
          if (Math.abs(computed - (inv.openingBalanceMilli ?? 0)) > 10) {
            const code = [...unitIdOf].find(([, u]) => u === unitId)?.[0];
            mismatches.push(`${codeOf.get(code ?? -1) ?? unitId} ${inv.series} ${inv.number}: sąskaitoje ${(inv.openingBalanceMilli! / 1000).toFixed(2)}, pagal istoriją ${(computed / 1000).toFixed(2)}`);
          }
        }
      }
      const unassigned = payments.filter((p) => !p.unitId).length;
      console.log(
        `Finansai iš senos sistemos: sąskaitos ${invoices.length} (eilučių ${invoiceLines.length}), mokėjimai ${payments.length}` +
          `${unassigned ? ` (be buto ${unassigned} — liks „Nepriskirti“)` : ""}, pradiniai likučiai ${adjustments.length} butams ` +
          `(suma ${(adjustments.reduce((s, a) => s + a.amountMilli, 0) / 1000).toFixed(2)} €).`
      );
      if (mismatches.length) {
        console.log(`  „Pradinė skola“ vėlesnėse sąskaitose nesutampa su istorija (${mismatches.length}) — mokėjimai, kurių sena sistema neturėjo?`);
        for (const m of mismatches.slice(0, 40)) console.log(`    ${m}`);
      }
      if (apply && building && companyRow) {
        // A re-run replaces what an earlier run imported.
        await prisma.$transaction([
          prisma.payment.deleteMany({ where: { buildingId: building.id, companyId: companyRow.id, source: "LEGACY_APP" } }),
          prisma.invoice.deleteMany({ where: { buildingId: building.id, companyId: companyRow.id, source: "LEGACY_APP" } }),
          prisma.ledgerAdjustment.deleteMany({ where: { buildingId: building.id, companyId: companyRow.id, imported: true } }),
          prisma.invoice.createMany({ data: invoices }),
          prisma.invoiceLine.createMany({ data: invoiceLines }),
          prisma.payment.createMany({ data: payments }),
          prisma.ledgerAdjustment.createMany({ data: adjustments }),
        ]);
      }
    }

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
          summary: `${building.name}: butai iš „${legacy.project.name}“ — nauji ${created}, atnaujinti ${updated}${withFinance ? ", sąskaitų ir mokėjimų istorija" : ""}`,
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
