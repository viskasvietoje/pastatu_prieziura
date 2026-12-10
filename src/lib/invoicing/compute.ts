import type { BillingService, CompanyService, ServiceBasis, UnitOccupancyStatus, UnitServiceLine } from "@prisma/client";
import { sectionOf } from "@/lib/sections";
import { prisma } from "@/lib/prisma";
import { lastKnownValues, type CumulativeField } from "@/lib/last-known";
import { occupantFor, sortOccupants } from "@/lib/occupants";
import { invoicedFor } from "@/lib/unit-invoicing";
import { buildingFinance } from "@/lib/finance";

/** Money is in milli-euros; every amount on an invoice is whole cents. */
export const cents = (milli: number) => Math.round(milli / 10) * 10;

export type InvoiceIssue = { tone: "warn" | "err"; text: string };

export type DraftLine = {
  name: string;
  unitLabel: string;
  service: BillingService;
  quantity: number | null;
  priceMicro: number | null;
  sumMilli: number | null;
  /** Price column decimals as on the old invoices: electricity/heating 3, the rest 2. */
  priceDecimals: number;
  /** Water: "nuo 123.4 iki 125.1". */
  note: string | null;
};

export type ExistingInvoice = {
  id: string;
  label: string | null;
  series: string | null;
  number: number | null;
  source: "APP" | "LEGACY_APP" | "SHEETS";
  status: "DRAFT" | "ISSUED" | "SENT";
  issueDate: string | null;
  grandTotalMilli: number;
  payableMilli: number;
  pdfKey: string | null;
  sentAt: string | null;
  sentTo: string | null;
  sentError: string | null;
  /** SMTP2GO: pending | delivered | soft_bounce | hard_bounce | spam (null: sent before it was followed). */
  deliveryStatus: string | null;
  deliveryDetail: string | null;
  deliveryRecipients: Array<{ email: string; bcc: boolean; status: string; detail?: string | null }>;
  /** Changes when the invoice is rewritten (a cache-buster for its PDF). */
  version: string;
};

/** Utility invoices (the company's services) or rent invoices (RentAgreement). */
export type InvoiceKind = "UTILITIES" | "RENT";

/** A unit's rent terms, as edited in Sąskaitos → Nuoma. */
export type RentTerms = {
  id: string | null;
  active: boolean;
  name: string;
  amountMilli: number | null;
  vatRate: number;
  fromMonth: string | null;
  toMonth: string | null;
  payerType: "INDIVIDUAL" | "COMPANY";
  payerName: string;
  payerCode: string | null;
  payerVatCode: string | null;
  payerAddress: string | null;
  invoiceEmail: string | null;
  bccEmails: string[];
};

export type InvoiceDraft = {
  kind: InvoiceKind;
  /** Rent invoices: the unit's terms (prefilled from its tenant when none are saved yet). */
  rent?: RentTerms;
  unitId: string;
  code: string;
  addressNumber: string | null;
  area: number;
  occupantId: string | null;
  status: UnitOccupancyStatus;
  payerName: string;
  /** Shown as "Mokėtojas" only for companies. */
  payerCompany: { code: string | null; vatCode: string | null; address: string | null } | null;
  emails: string[];
  bcc: string[];
  series: string | null;
  vatRate: number | null;
  lines: DraftLine[];
  totalMilli: number | null;
  vatMilli: number | null;
  grandTotalMilli: number | null;
  openingBalanceMilli: number | null;
  payableMilli: number | null;
  issues: InvoiceIssue[];
  existing: ExistingInvoice | null;
};

export type CompanyForInvoices = {
  id: string;
  name: string;
  legalCode: string | null;
  vatCode: string | null;
  address: string | null;
  email: string | null;
  senderEmail: string | null;
  bankAccount: string | null;
  logoUrl: string | null;
  bannerUrl: string | null;
  filePrefix: string | null;
  seriesRented: string | null;
  seriesSold: string | null;
  vatRented: number | null;
  vatSold: number | null;
  rentEnabled: boolean;
  utilitiesRentedOnly: boolean;
  rentSeriesNoVat: string | null;
  rentSeriesVat: string | null;
};

export const COMPANY_INVOICE_FIELDS = {
  id: true,
  name: true,
  legalCode: true,
  vatCode: true,
  address: true,
  email: true,
  senderEmail: true,
  bankAccount: true,
  logoUrl: true,
  bannerUrl: true,
  filePrefix: true,
  seriesRented: true,
  seriesSold: true,
  vatRented: true,
  vatSold: true,
  rentEnabled: true,
  utilitiesRentedOnly: true,
  rentSeriesNoVat: true,
  rentSeriesVat: true,
} as const;

/** Whether this company's invoices can be written here at all. */
export const companyInvoices = (c: CompanyForInvoices, kind: InvoiceKind = "UTILITIES") =>
  kind === "RENT" ? c.rentEnabled : Boolean(c.seriesRented || c.seriesSold);

/** "a@x.lt; b@y.lt," → ["a@x.lt", "b@y.lt"]. */
export function splitEmails(value: string | null | undefined): string[] {
  return (value ?? "")
    .split(/[;,\s]+/)
    .map((e) => e.trim())
    .filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
}

/**
 * The unit's copies (BCC) for one company's invoice: a copy marked for one company
 * only (Unit.bccCompanies: { e-mail: companyId }) goes with that company's invoices.
 */
export function bccFor(bccEmails: string[], bccCompanies: unknown, companyId: string): string[] {
  const only = bccCompanies && typeof bccCompanies === "object" ? (bccCompanies as Record<string, unknown>) : {};
  return bccEmails.flatMap((e) => splitEmails(e)).filter((e) => {
    const c = only[e.toLowerCase()];
    return typeof c !== "string" || c === companyId;
  });
}

const natural = (a: string, b: string) => a.localeCompare(b, "lt", { numeric: true, sensitivity: "base" });

/** Which meter a COMMON line is billed from, and its tariff column. */
const METERED: Partial<Record<BillingService, { field: CumulativeField; tariff: "electricityMicro" | "hotWaterMicro" | "coldWaterMicro" | "heatingMicro"; decimals: number; label: string }>> = {
  ELECTRICITY: { field: "electricity", tariff: "electricityMicro", decimals: 3, label: "elektros" },
  HOT_WATER: { field: "hotWater", tariff: "hotWaterMicro", decimals: 2, label: "karšto vandens" },
  COLD_WATER: { field: "coldWater", tariff: "coldWaterMicro", decimals: 2, label: "šalto vandens" },
  HEATING: { field: "heating", tariff: "heatingMicro", decimals: 3, label: "šildymo" },
  // Heat for hot water: the hot water m³ × the line's factor (51 kWh/m³), at the heat price.
  HOT_WATER_HEAT: { field: "hotWater", tariff: "heatingMicro", decimals: 4, label: "karšto vandens šilumos" },
};

/** The month's tariff column a service is priced from (when it has no fixed price). */
export const TARIFF_COLUMN: Partial<Record<BillingService, TariffColumn>> = {
  ELECTRICITY: "electricityMicro",
  HOT_WATER: "hotWaterMicro",
  COLD_WATER: "coldWaterMicro",
  HEATING: "heatingMicro",
  HOT_WATER_HEAT: "heatingMicro",
  METER_FEE: "meterFeeMicro",
  COMMON_ELECTRICITY: "commonElectricityMicro",
  COMMON_HEATING: "commonHeatingMicro",
};
export type TariffColumn =
  | "electricityMicro"
  | "hotWaterMicro"
  | "coldWaterMicro"
  | "heatingMicro"
  | "meterFeeMicro"
  | "commonElectricityMicro"
  | "commonHeatingMicro";
const TARIFF_COLUMNS: TariffColumn[] = ["electricityMicro", "hotWaterMicro", "coldWaterMicro", "heatingMicro", "meterFeeMicro", "commonElectricityMicro", "commonHeatingMicro"];

/** One invoice line to work out: how much (basis) and at what price (fixed, else the month's tariff). */
type LineSpec = {
  service: BillingService;
  name: string;
  unitLabel: string;
  basis: ServiceBasis;
  quantity: number | null;
  priceMicro: number | null;
  decimals: number;
  individual: boolean;
  /** Quantity = consumption × factor (hot water m³ × 51 kWh). */
  factor?: number | null;
  /** Another tariff column for the price (hot water at the cold water price). */
  priceTariff?: TariffColumn | null;
  /** Quantity from the Miesto gijos invoice (HeatAllocation). */
  fromHeatInvoice?: boolean;
};
type UnitLine = Pick<UnitServiceLine, "service" | "kind" | "name" | "unitLabel" | "quantity" | "priceMicro">;

/**
 * The company's own list (CompanyService), in its order: lines for every unit
 * (ALL), for units that have the service in their settings (UNIT_LINE), or for
 * units billed for electricity (ELECTRICITY). A company that bills by the
 * units' settings also gets their other fixed lines, after its own.
 */
function catalogueSpecs(catalogue: CompanyService[], u: { serviceLines: UnitLine[] }): LineSpec[] {
  const has = (service: BillingService) => u.serviceLines.find((l) => l.service === service);
  const specs: LineSpec[] = [];
  for (const cs of catalogue) {
    const own = has(cs.service);
    if (cs.scope === "UNIT_LINE" && !own) continue;
    if (cs.scope === "ELECTRICITY" && !has("ELECTRICITY")) continue;
    specs.push({
      service: cs.service,
      name: cs.name,
      unitLabel: cs.unitLabel,
      basis: cs.basis,
      quantity: cs.basis === "MONTHLY" ? (own?.quantity ?? 1) : null,
      // A fixed company price; else a price set on the unit; else the month's tariff.
      priceMicro: cs.priceMicro ?? (own?.kind === "INDIVIDUAL" ? own.priceMicro : null),
      decimals: cs.priceDecimals,
      individual: false,
      factor: cs.factor,
      priceTariff: TARIFF_COLUMNS.includes(cs.priceTariff as TariffColumn) ? (cs.priceTariff as TariffColumn) : null,
      fromHeatInvoice: cs.fromHeatInvoice,
    });
  }
  if (catalogue.some((cs) => cs.scope !== "ALL")) {
    const covered = new Set(catalogue.map((cs) => cs.service));
    for (const l of u.serviceLines) {
      if (l.kind === "INDIVIDUAL" && !covered.has(l.service)) specs.push(individualSpec(l));
    }
  }
  return specs;
}

const individualSpec = (l: UnitLine): LineSpec => ({
  service: l.service,
  name: l.name,
  unitLabel: l.unitLabel,
  basis: "MONTHLY",
  quantity: l.quantity,
  priceMicro: l.priceMicro,
  decimals: 2,
  individual: true,
});

/** Without a company list: the unit's own lines, as imported from the old system. */
function unitLineSpecs(lines: UnitLine[]): LineSpec[] {
  return lines.map((l) => {
    if (l.kind === "INDIVIDUAL") return individualSpec(l);
    if (l.service === "METER_FEE") {
      return { service: l.service, name: l.name, unitLabel: l.unitLabel, basis: "MONTHLY", quantity: l.quantity ?? 1, priceMicro: null, decimals: 2, individual: false };
    }
    return { service: l.service, name: l.name, unitLabel: l.unitLabel, basis: "CONSUMPTION", quantity: null, priceMicro: null, decimals: METERED[l.service]?.decimals ?? 2, individual: false };
  });
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;
const fmtReading = (x: number) => String(round3(x));

/**
 * The invoices of one company for one service month: units with "Rašoma
 * sąskaita" for that month, owned (KMN) or rented (MNK). Already written
 * invoices come along as `existing`; the lines are always worked out afresh
 * from the readings, tariffs and the unit's service lines.
 */
export async function computeInvoiceDrafts(
  buildingId: string,
  company: CompanyForInvoices,
  year: number,
  month: number
): Promise<InvoiceDraft[]> {
  const [units, tariff, existingInvoices, finance] = await Promise.all([
    prisma.unit.findMany({
      where: { buildingId },
      include: {
        serviceLines: { where: { active: true }, orderBy: { sortOrder: "asc" } },
        occupants: true,
        readings: { where: { year, month } },
      },
    }),
    prisma.tariffMonth.findUnique({ where: { buildingId_year_month: { buildingId, year, month } } }),
    prisma.invoice.findMany({
      where: { buildingId, companyId: company.id, year, month, kind: "UTILITIES" },
      orderBy: { createdAt: "desc" },
    }),
    buildingFinance(buildingId, company.id, new Date(), "UTILITIES"),
  ]);
  const ym = `${year}-${String(month).padStart(2, "0")}`;
  // A company writing utilities only for ticked units (UAB E47) uses the services
  // and extra lines of the building's main company for flats; its own catalogue
  // (if any) is for commercial premises.
  const lookup = (companyId: string) =>
    Promise.all([
      prisma.companyService.findMany({ where: { companyId, active: true }, orderBy: { sortOrder: "asc" } }),
      // Extra lines for this month (Tarifai → „+“), after the company's own.
      prisma.extraCharge.findMany({
        where: { buildingId, companyId, fromMonth: { lte: ym }, toMonth: { gte: ym } },
        orderBy: { createdAt: "asc" },
      }),
    ]);
  const [ownCatalogue, ownExtras] = await lookup(company.id);
  let borrowed: Awaited<ReturnType<typeof lookup>> | null = null;
  if (company.utilitiesRentedOnly) {
    const main = await prisma.company.findFirst({
      where: {
        id: { not: company.id },
        utilitiesRentedOnly: false,
        OR: [{ seriesRented: { not: null } }, { seriesSold: { not: null } }],
        services: { some: { active: true } },
        organization: { buildings: { some: { id: buildingId } } },
        AND: [{ OR: [{ buildingId: null }, { buildingId }] }],
      },
      orderBy: [{ buildingId: { sort: "desc", nulls: "last" } }, { sortOrder: "asc" }],
      select: { id: true },
    });
    if (main) borrowed = await lookup(main.id);
  }
  const pricesOf = (u: { type: string }): Awaited<ReturnType<typeof lookup>> =>
    borrowed && (u.type !== "COMMERCIAL" || ownCatalogue.length === 0) ? borrowed : [ownCatalogue, ownExtras];

  // „Sąskaitą rašo“ ticks in the unit settings: who writes the unit's utilities
  // invoice. With nothing ticked, the usual companies (not „only ticked units“ ones).
  const writtenHere = new Set(existingInvoices.map((i) => i.unitId));
  const writesFor = (u: { id: string; invoiceCompanyIds: string[] }) =>
    writtenHere.has(u.id) || (u.invoiceCompanyIds.length ? u.invoiceCompanyIds.includes(company.id) : !company.utilitiesRentedOnly);
  const invoiced = units
    .filter((u) => !u.meterOfUnitId && invoicedFor(u, year, month) && writesFor(u))
    .sort((a, b) => natural(a.projectNumber ?? a.number, b.projectNumber ?? b.number));
  // Extra meters of merged units (D2-32 with D2-31): their water goes on the main unit's invoice.
  const extraMetersOf = new Map<string, typeof units>();
  for (const x of units) {
    if (!x.meterOfUnitId) continue;
    extraMetersOf.set(x.meterOfUnitId, [...(extraMetersOf.get(x.meterOfUnitId) ?? []), x]);
  }
  // Shared meters: K-BEK takes a share of K-Picerija's water; K-Picerija's
  // electricity is its meter minus K-BEK's.
  const unitById = new Map(units.map((x) => [x.id, x]));
  const sharersOf = new Map<string, typeof units>();
  for (const x of units) {
    if (!x.waterShareOfUnitId || !x.waterSharePercent) continue;
    sharersOf.set(x.waterShareOfUnitId, [...(sharersOf.get(x.waterShareOfUnitId) ?? []), x]);
  }
  const known = await lastKnownValues(
    [
      ...new Set([
        ...invoiced.map((u) => u.id),
        ...units.filter((x) => x.meterOfUnitId).map((x) => x.id),
        ...units.flatMap((x) => [x.waterShareOfUnitId, x.electricityMinusUnitId]).filter((x): x is string => !!x),
      ]),
    ],
    year,
    month
  );
  const heatOf = new Map(
    (await prisma.heatAllocation.findMany({ where: { unitId: { in: invoiced.map((u) => u.id) }, year, month } })).map((a) => [a.unitId, a]),
  );
  const existingByUnit = new Map<string, (typeof existingInvoices)[number]>();
  for (const inv of existingInvoices) if (!existingByUnit.has(inv.unitId)) existingByUnit.set(inv.unitId, inv);
  const financeByUnit = new Map(finance.units.map((u) => [u.id, u]));

  const drafts: InvoiceDraft[] = [];
  for (const u of invoiced) {
    const sorted = sortOccupants(u.occupants);
    const occ = sorted.length ? occupantFor(sorted, year, month) : null;
    const status = occ?.occupancyStatus ?? u.occupancyStatus;
    if (status === "VACANT") continue; // „Parduodamas“ — sąskaitos nerašomos

    const issues: InvoiceIssue[] = [];
    // A company writing only ticked units' utilities may have one series for all of them.
    const series = (status === "RENTED" ? company.seriesRented : company.seriesSold) ?? (company.utilitiesRentedOnly ? (company.seriesRented ?? company.seriesSold) : null);
    const vatRate = (status === "RENTED" ? company.vatRented : company.vatSold) ?? (company.utilitiesRentedOnly ? (company.vatRented ?? company.vatSold) : null);
    if (!series || vatRate === null) {
      issues.push({ tone: "err", text: `${company.name}: ${status === "RENTED" ? "nuomojamiems" : "parduotiems"} butams serija / PVM nenustatyti` });
    }

    const payerName = (occ ? occ.name : u.ownerName) ?? "";
    const isCompany = (occ ? occ.ownerType : u.ownerType) === "COMPANY" || Boolean(occ ? occ.companyCode : u.ownerCompanyCode);
    const payerCompany = isCompany
      ? {
          code: (occ ? occ.companyCode : u.ownerCompanyCode) ?? null,
          vatCode: (occ ? occ.vatCode : u.ownerVatCode) ?? null,
          address: (occ ? occ.address : u.ownerAddress) ?? null,
        }
      : null;
    const emails = splitEmails(occ ? occ.invoiceEmail : u.invoiceEmail);
    const bcc = bccFor(occ ? occ.bccEmails : u.bccEmails, u.bccCompanies, company.id);
    if (!payerName) issues.push({ tone: "warn", text: "Nenurodytas savininkas / nuomininkas" });

    // Consumption = this month's reading − the last one before it.
    const readingOf = (unit: typeof u) => unit.readings[0];
    const reading = readingOf(u);
    const consumptionOf = (unit: typeof u, field: CumulativeField): { qty: number | null; from?: number; to?: number; why?: string } => {
      const r = readingOf(unit);
      const cur = r?.[field] ?? null;
      if (cur === null) return { qty: null, why: "nėra šio mėnesio rodmens" };
      const before = (known.get(unit.id) ?? {})[field];
      if (before === undefined) return { qty: null, why: "nėra ankstesnio rodmens" };
      return { qty: round3(cur - before), from: before, to: cur };
    };
    const extraMeters = extraMetersOf.get(u.id) ?? [];
    const prev = known.get(u.id) ?? {};
    // Electricity of one unit: old sheet values are the month's kWh, not a meter reading.
    const electricityOf = (unit: typeof u): { qty: number | null; from?: number; to?: number; why?: string } => {
      const r = readingOf(unit);
      if (r?.electricityLegacy) return r.electricity === null ? { qty: null, why: "nėra rodmens" } : { qty: round3(r.electricity) };
      return consumptionOf(unit, "electricity");
    };
    const consumption = (field: CumulativeField): { qty: number | null; from?: number; to?: number; why?: string } => {
      // A day/night meter: both together, the split shown on the line.
      if (field === "electricity" && u.electricityTwoZone) {
        const day = consumptionOf(u, "electricity");
        const night = consumptionOf(u, "electricityNight");
        if (day.qty === null) return { qty: null, why: `dieninis tarifas: ${day.why}` };
        if (night.qty === null) return { qty: null, why: `naktinis tarifas: ${night.why}` };
        // The invoice shows just the total, without „nuo … iki“.
        return { qty: round3(day.qty + night.qty) };
      }
      // A shared water meter: the owner gets its rounded share, the others the rest (no „nuo … iki“).
      if (field === "coldWater" || field === "hotWater") {
        const owner = u.waterShareOfUnitId ? unitById.get(u.waterShareOfUnitId) : u;
        const sharers = owner ? sharersOf.get(owner.id) : undefined;
        if (owner && sharers?.length) {
          const all = consumptionOf(owner, field);
          if (all.qty === null) return { qty: null, why: `${owner.projectNumber ?? owner.number}: ${all.why}` };
          const taken = sharers.reduce((sum, x) => sum + (x.waterSharePercent ?? 0), 0);
          const ownerQty = Math.round((all.qty * (100 - taken)) / 100);
          if (owner.id === u.id) return { qty: ownerQty };
          return { qty: sharers.length === 1 ? round3(all.qty - ownerQty) : Math.round((all.qty * (u.waterSharePercent ?? 0)) / 100) };
        }
      }
      // A meter behind which another unit has its own: this unit's kWh less the other's.
      if (field === "electricity" && u.electricityMinusUnitId) {
        const other = unitById.get(u.electricityMinusUnitId);
        const mine = electricityOf(u);
        const theirs = other ? electricityOf(other) : { qty: null, why: "patalpa nerasta" };
        if (mine.qty === null) return { qty: null, why: mine.why };
        if (theirs.qty === null) return { qty: null, why: `${other?.projectNumber ?? other?.number ?? "—"}: ${theirs.why}` };
        return { qty: round3(mine.qty - theirs.qty) };
      }
      if (field === "electricity" && reading?.electricityLegacy) {
        return reading.electricity === null ? { qty: null, why: "nėra rodmens" } : { qty: round3(reading.electricity) };
      }
      const cur = reading?.[field] ?? null;
      if (cur === null) return { qty: null, why: "nėra šio mėnesio rodmens" };
      const before = prev[field];
      if (before === undefined) return { qty: null, why: "nėra ankstesnio rodmens" };
      return { qty: round3(cur - before), from: before, to: cur };
    };

    const [catalogue, extras] = pricesOf(u);
    const specs = catalogue.length ? catalogueSpecs(catalogue, u) : unitLineSpecs(u.serviceLines);
    const section = sectionOf(u.projectNumber);
    for (const x of extras) {
      if (x.target === "UNIT" && x.unitId !== u.id) continue;
      if (x.target === "SECTION" && x.section !== section) continue;
      specs.push({
        service: "OTHER",
        name: x.name,
        unitLabel: x.unitLabel,
        basis: x.basis,
        quantity: x.basis === "MONTHLY" ? 1 : null,
        priceMicro: x.priceMicro,
        decimals: 2,
        individual: true,
      });
    }
    const lines: DraftLine[] = [];
    let total: number | null = 0;
    for (const sp of specs) {
      let qty: number | null = null;
      let note: string | null = null;
      if (sp.fromHeatInvoice) {
        // From the Miesto gijos invoice's detail for this unit.
        const a = heatOf.get(u.id);
        const v = !a ? null : sp.service === "HEATING" ? a.heatingKwh : sp.service === "COMMON_HEATING" ? a.commonKwh : sp.service === "HOT_WATER_HEAT" ? a.hotWaterHeatKwh : null;
        qty = v === null || v === undefined ? null : round3(v * (sp.factor ?? 1));
        if (qty === null) issues.push({ tone: "warn", text: `„${sp.name}“: nėra ${ym} Miesto gijų sąskaitos kiekio (Tiekėjai → įkelti sąskaitą)` });
      } else if (sp.basis === "CONSUMPTION") {
        const m = METERED[sp.service];
        if (!m) {
          issues.push({ tone: "warn", text: `„${sp.name}“: nežinomas skaičiavimas — nurodykite kiekį ir kainą` });
        } else {
          const c = consumption(m.field);
          qty = c.qty === null || !sp.factor ? c.qty : round3(c.qty * sp.factor);
          if (c.from !== undefined && c.to !== undefined && !sp.factor && (m.field === "coldWater" || m.field === "hotWater" || m.field === "heating" || m.field === "electricity")) {
            note = `nuo ${fmtReading(c.from)} iki ${fmtReading(c.to)}`;
          }
          if (c.qty === null) issues.push({ tone: "warn", text: `Trūksta ${m.label} suvartojimo (${c.why})` });
          else if (c.qty < 0) issues.push({ tone: "err", text: `Anomalija: neigiamas ${m.label} suvartojimas (${c.qty})` });
        }
      } else if (sp.basis === "AREA") {
        qty = u.area > 0 ? round3(u.area) : null;
        if (qty === null) issues.push({ tone: "warn", text: "Nenurodytas buto plotas" });
      } else {
        qty = sp.quantity ?? 1;
      }
      const col = sp.priceTariff ?? TARIFF_COLUMN[sp.service];
      const price = sp.priceMicro ?? (col ? (tariff?.[col] ?? null) : null);
      if (!price) {
        issues.push({
          tone: "warn",
          text: sp.individual ? `Trūksta kainos: „${sp.name}“` : `Nėra ${ym} kainos: „${sp.name}“ (Tarifai)`,
        });
      }
      // A negative consumption is still shown on the line (as the old invoices did), but no total is given.
      const sum = qty !== null && price ? cents((qty * price) / 1000) : null;
      if (sum === null || (qty !== null && qty < 0)) total = null;
      else if (total !== null) total += sum;
      lines.push({ name: sp.name, unitLabel: sp.unitLabel, service: sp.service, quantity: qty, priceMicro: price, sumMilli: sum, priceDecimals: sp.decimals, note });

      // The same water service once more for each extra meter of a merged unit.
      const field = sp.basis === "CONSUMPTION" ? METERED[sp.service]?.field : undefined;
      if (field === "coldWater" || field === "hotWater") {
        for (const x of extraMeters) {
          const label = x.projectNumber ?? x.number;
          const c = consumptionOf(x, field);
          if (c.qty === null) issues.push({ tone: "warn", text: `Trūksta ${label} skaitliuko ${METERED[sp.service]!.label} suvartojimo (${c.why})` });
          else if (c.qty < 0) issues.push({ tone: "err", text: `Anomalija: neigiamas ${label} skaitliuko ${METERED[sp.service]!.label} suvartojimas (${c.qty})` });
          const xSum = c.qty !== null && price ? cents((c.qty * price) / 1000) : null;
          if (xSum === null || (c.qty !== null && c.qty < 0)) total = null;
          else if (total !== null) total += xSum;
          lines.push({
            name: `${sp.name} (${label} skaitliukas)`,
            unitLabel: sp.unitLabel,
            service: sp.service,
            quantity: c.qty,
            priceMicro: price,
            sumMilli: xSum,
            priceDecimals: sp.decimals,
            note: c.from !== undefined && c.to !== undefined ? `nuo ${fmtReading(c.from)} iki ${fmtReading(c.to)}` : null,
          });
          if (readingOf(x)?.status === "DRAFT") issues.push({ tone: "warn", text: `${label} skaitliukų rodmenys dar nepateikti / nepatvirtinti` });
        }
      }
    }
    if (specs.length === 0) {
      total = null;
      issues.push({ tone: "warn", text: catalogue.length ? `${company.name}: šiam butui netaikoma nė viena paslauga` : "Butui nenurodytos sąskaitos eilutės" });
    }
    if (reading && reading.status === "DRAFT" && specs.some((sp) => sp.basis === "CONSUMPTION")) {
      issues.push({ tone: "warn", text: "Šio mėnesio rodmenys dar nepateikti / nepatvirtinti" });
    }

    const vat = total !== null && vatRate !== null ? cents((total * vatRate) / 100) : null;
    const grand = total !== null && vat !== null ? total + vat : null;

    // Opening balance: that payer's account now, without this month's invoice if it was already written.
    const existing = existingByUnit.get(u.id) ?? null;
    const fin = financeByUnit.get(u.id);
    const account = fin?.accounts.find((a) => a.id === (occ?.id ?? null)) ?? fin?.accounts.find((a) => a.current) ?? fin?.accounts[0];
    let opening: number | null = null;
    if (account) {
      const already = existing ? account.entries.find((e) => e.kind === "invoice" && e.id === existing.id) : undefined;
      opening = cents(account.balanceMilli - (already?.amountMilli ?? 0));
    } else {
      opening = 0;
    }

    drafts.push({
      kind: "UTILITIES",
      unitId: u.id,
      code: u.projectNumber ?? u.number,
      addressNumber: u.addressNumber,
      area: u.area,
      occupantId: occ?.id ?? null,
      status,
      payerName,
      payerCompany,
      emails,
      bcc,
      series: series ?? null,
      vatRate,
      lines,
      totalMilli: total,
      vatMilli: vat,
      grandTotalMilli: grand,
      openingBalanceMilli: opening,
      payableMilli: grand !== null && opening !== null ? grand + opening : null,
      issues,
      existing: existing ? existingOf(existing) : null,
    });
  }
  return drafts;
}

type InvoiceRow = Awaited<ReturnType<typeof prisma.invoice.findMany>>[number];
const existingOf = (existing: InvoiceRow): ExistingInvoice => ({
  id: existing.id,
  label: existing.series && existing.number !== null ? `${existing.series}-${existing.number}` : null,
  series: existing.series,
  number: existing.number,
  source: existing.source,
  status: existing.status,
  issueDate: existing.issueDate ? existing.issueDate.toISOString().slice(0, 10) : null,
  grandTotalMilli: existing.grandTotalMilli,
  payableMilli: existing.payableMilli,
  pdfKey: existing.pdfKey,
  sentAt: existing.sentAt ? existing.sentAt.toISOString() : null,
  sentTo: existing.sentTo,
  sentError: existing.sentError,
  deliveryStatus: existing.deliveryStatus,
  deliveryDetail: existing.deliveryDetail,
  deliveryRecipients: Array.isArray(existing.deliveryRecipients) ? (existing.deliveryRecipients as ExistingInvoice["deliveryRecipients"]) : [],
  version: String(existing.updatedAt.getTime()),
});

/** The drafts of one kind. */
export function computeDrafts(kind: InvoiceKind, buildingId: string, company: CompanyForInvoices, year: number, month: number) {
  return kind === "RENT" ? computeRentDrafts(buildingId, company, year, month) : computeInvoiceDrafts(buildingId, company, year, month);
}

/** Rent series by VAT: 0 % → rentSeriesNoVat, otherwise rentSeriesVat. */
export const rentSeriesFor = (c: CompanyForInvoices, vatRate: number) => (vatRate === 0 ? c.rentSeriesNoVat : c.rentSeriesVat);

/**
 * Rent invoices of a month: units with rent terms for that month, and units
 * rented out that month without terms yet (to be filled in). One line — the
 * month's rent; the opening balance is from the rent account only.
 */
export async function computeRentDrafts(buildingId: string, company: CompanyForInvoices, year: number, month: number): Promise<InvoiceDraft[]> {
  const ym = `${year}-${String(month).padStart(2, "0")}`;
  const [units, agreements, existingInvoices, finance] = await Promise.all([
    prisma.unit.findMany({ where: { buildingId }, include: { occupants: true } }),
    prisma.rentAgreement.findMany({ where: { buildingId, companyId: company.id } }),
    prisma.invoice.findMany({
      where: { buildingId, companyId: company.id, year, month, kind: "RENT" },
      orderBy: { createdAt: "desc" },
    }),
    // Only rent is carried over onto a rent invoice (utilities have their own account).
    buildingFinance(buildingId, company.id, new Date(), "RENT"),
  ]);
  const financeByUnit = new Map(finance.units.map((x) => [x.id, x]));
  const byUnit = new Map(agreements.map((a) => [a.unitId, a]));
  const existingByUnit = new Map<string, InvoiceRow>();
  for (const inv of existingInvoices) if (!existingByUnit.has(inv.unitId)) existingByUnit.set(inv.unitId, inv);

  const drafts: InvoiceDraft[] = [];
  for (const u of [...units].sort((a, b) => natural(a.projectNumber ?? a.number, b.projectNumber ?? b.number))) {
    const sorted = sortOccupants(u.occupants);
    const occ = sorted.length ? occupantFor(sorted, year, month) : null;
    const status = occ?.occupancyStatus ?? u.occupancyStatus;
    const a = byUnit.get(u.id);
    const inMonth = a && a.active && (!a.fromMonth || a.fromMonth <= ym) && (!a.toMonth || a.toMonth >= ym);
    const existing = existingByUnit.get(u.id) ?? null;
    if (!inMonth && !existing && !(status === "RENTED" && !a)) continue;

    const terms: RentTerms = a
      ? {
          id: a.id,
          active: a.active,
          name: a.name,
          amountMilli: a.amountMilli,
          vatRate: a.vatRate,
          fromMonth: a.fromMonth,
          toMonth: a.toMonth,
          payerType: a.payerType,
          payerName: a.payerName,
          payerCode: a.payerCode,
          payerVatCode: a.payerVatCode,
          payerAddress: a.payerAddress,
          invoiceEmail: a.invoiceEmail,
          bccEmails: a.bccEmails,
        }
      : {
          id: null,
          active: true,
          name: u.type === "COMMERCIAL" ? "Patalpų nuoma" : "Buto nuoma",
          amountMilli: null,
          vatRate: 21,
          fromMonth: ym,
          toMonth: null,
          payerType: (occ ? occ.ownerType : u.ownerType) ?? "INDIVIDUAL",
          payerName: (occ ? occ.name : u.ownerName) ?? "",
          payerCode: (occ ? occ.companyCode : u.ownerCompanyCode) ?? null,
          payerVatCode: (occ ? occ.vatCode : u.ownerVatCode) ?? null,
          payerAddress: (occ ? occ.address : u.ownerAddress) ?? null,
          invoiceEmail: (occ ? occ.invoiceEmail : u.invoiceEmail) ?? null,
          bccEmails: occ ? occ.bccEmails : u.bccEmails,
        };

    const issues: InvoiceIssue[] = [];
    if (!a) issues.push({ tone: "err", text: "Nenustatytos nuomos sąlygos" });
    else if (!inMonth) issues.push({ tone: "err", text: a.active ? `Nuoma šiam mėnesiui netaikoma (${a.fromMonth ?? "…"} – ${a.toMonth ?? "…"})` : "Nuoma išjungta" });
    const series = rentSeriesFor(company, terms.vatRate);
    if (!series) issues.push({ tone: "err", text: `Nenurodyta nuomos serija (${terms.vatRate} % PVM) — „Numeracija“` });
    if (!terms.payerName) issues.push({ tone: "warn", text: "Nenurodytas nuomininkas" });
    const total = a && inMonth ? cents(terms.amountMilli ?? 0) : null;
    const vat = total !== null ? cents((total * terms.vatRate) / 100) : null;
    const grand = total !== null && vat !== null ? total + vat : null;
    const isCompany = terms.payerType === "COMPANY";
    const fin = financeByUnit.get(u.id);
    const account = fin?.accounts.find((x) => x.id === (occ?.id ?? null)) ?? fin?.accounts.find((x) => x.current) ?? fin?.accounts[0];
    const already = existing && account ? account.entries.find((e) => e.kind === "invoice" && e.id === existing.id) : undefined;
    const opening = account ? cents(account.balanceMilli - (already?.amountMilli ?? 0)) : 0;

    drafts.push({
      kind: "RENT",
      rent: terms,
      unitId: u.id,
      code: u.projectNumber ?? u.number,
      addressNumber: u.addressNumber,
      area: u.area,
      occupantId: occ?.id ?? null,
      status,
      payerName: terms.payerName,
      payerCompany: isCompany ? { code: terms.payerCode, vatCode: terms.payerVatCode, address: terms.payerAddress } : null,
      emails: splitEmails(terms.invoiceEmail),
      bcc: terms.bccEmails.flatMap((e) => splitEmails(e)),
      series: series ?? null,
      vatRate: terms.vatRate,
      lines:
        a && inMonth
          ? [{ name: terms.name, unitLabel: "mėn.", service: "OTHER", quantity: 1, priceMicro: (terms.amountMilli ?? 0) * 1000, sumMilli: total, priceDecimals: 2, note: null }]
          : [],
      totalMilli: total,
      vatMilli: vat,
      grandTotalMilli: grand,
      openingBalanceMilli: opening,
      payableMilli: grand !== null ? grand + opening : null,
      issues,
      existing: existing ? existingOf(existing) : null,
    });
  }
  return drafts;
}

/** A draft can be written: a series, every amount known, no errors. */
export function blockingReason(d: InvoiceDraft): string | null {
  if (!d.series || d.vatRate === null) return "Įmonei nenurodyta šio buto sąskaitų serija";
  const errs = d.issues.filter((i) => i.tone === "err");
  if (errs.length) return errs.map((i) => i.text).join("; ");
  if (d.grandTotalMilli === null || d.payableMilli === null || d.totalMilli === null || d.vatMilli === null) {
    return d.issues.map((i) => i.text).join("; ") || "Trūksta duomenų sąskaitai paskaičiuoti";
  }
  return null;
}
