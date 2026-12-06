import type { BillingService, UnitOccupancyStatus } from "@prisma/client";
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
  /** Changes when the invoice is rewritten (a cache-buster for its PDF). */
  version: string;
};

export type InvoiceDraft = {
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
} as const;

/** Whether this company's invoices can be written here at all. */
export const companyInvoices = (c: CompanyForInvoices) => Boolean(c.seriesRented || c.seriesSold);

/** "a@x.lt; b@y.lt," → ["a@x.lt", "b@y.lt"]. */
export function splitEmails(value: string | null | undefined): string[] {
  return (value ?? "")
    .split(/[;,\s]+/)
    .map((e) => e.trim())
    .filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
}

const natural = (a: string, b: string) => a.localeCompare(b, "lt", { numeric: true, sensitivity: "base" });

/** Which meter a COMMON line is billed from, and its tariff column. */
const METERED: Partial<Record<BillingService, { field: CumulativeField; tariff: "electricityMicro" | "hotWaterMicro" | "coldWaterMicro" | "heatingMicro"; decimals: number; label: string }>> = {
  ELECTRICITY: { field: "electricity", tariff: "electricityMicro", decimals: 3, label: "elektros" },
  HOT_WATER: { field: "hotWater", tariff: "hotWaterMicro", decimals: 2, label: "karšto vandens" },
  COLD_WATER: { field: "coldWater", tariff: "coldWaterMicro", decimals: 2, label: "šalto vandens" },
  HEATING: { field: "heating", tariff: "heatingMicro", decimals: 3, label: "šildymo" },
};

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
      where: { buildingId, companyId: company.id, year, month },
      orderBy: { createdAt: "desc" },
    }),
    buildingFinance(buildingId, company.id),
  ]);

  const invoiced = units.filter((u) => invoicedFor(u, year, month)).sort((a, b) => natural(a.projectNumber ?? a.number, b.projectNumber ?? b.number));
  const known = await lastKnownValues(
    invoiced.map((u) => u.id),
    year,
    month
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
    const series = status === "RENTED" ? company.seriesRented : company.seriesSold;
    const vatRate = status === "RENTED" ? company.vatRented : company.vatSold;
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
    const bcc = (occ ? occ.bccEmails : u.bccEmails).flatMap((e) => splitEmails(e));
    if (!payerName) issues.push({ tone: "warn", text: "Nenurodytas savininkas / nuomininkas" });

    // Consumption = this month's reading − the last one before it.
    const reading = u.readings[0];
    const prev = known.get(u.id) ?? {};
    const consumption = (field: CumulativeField): { qty: number | null; from?: number; to?: number; why?: string } => {
      if (field === "electricity" && reading?.electricityLegacy) {
        return reading.electricity === null ? { qty: null, why: "nėra rodmens" } : { qty: round3(reading.electricity) };
      }
      const cur = reading?.[field] ?? null;
      if (cur === null) return { qty: null, why: "nėra šio mėnesio rodmens" };
      const before = prev[field];
      if (before === undefined) return { qty: null, why: "nėra ankstesnio rodmens" };
      return { qty: round3(cur - before), from: before, to: cur };
    };

    const lines: DraftLine[] = [];
    let total: number | null = 0;
    for (const l of u.serviceLines) {
      if (l.kind === "INDIVIDUAL") {
        if (l.quantity === null || l.priceMicro === null) {
          total = null;
          issues.push({ tone: "warn", text: `Trūksta kiekio / kainos: „${l.name}“` });
          lines.push({ name: l.name, unitLabel: l.unitLabel, service: l.service, quantity: l.quantity, priceMicro: l.priceMicro, sumMilli: null, priceDecimals: 2, note: null });
          continue;
        }
        const sum = cents((l.quantity * l.priceMicro) / 1000);
        if (total !== null) total += sum;
        lines.push({ name: l.name, unitLabel: l.unitLabel, service: l.service, quantity: l.quantity, priceMicro: l.priceMicro, sumMilli: sum, priceDecimals: 2, note: null });
        continue;
      }

      // COMMON: the price comes from the month's tariffs.
      if (l.service === "METER_FEE") {
        const price = tariff?.meterFeeMicro ?? null;
        const qty = l.quantity ?? 1;
        if (!price) {
          total = null;
          issues.push({ tone: "warn", text: `Nėra ${year}-${String(month).padStart(2, "0")} skaitiklio mokesčio tarifo` });
          lines.push({ name: l.name, unitLabel: l.unitLabel, service: l.service, quantity: qty, priceMicro: null, sumMilli: null, priceDecimals: 2, note: null });
          continue;
        }
        const sum = cents((qty * price) / 1000);
        if (total !== null) total += sum;
        lines.push({ name: l.name, unitLabel: l.unitLabel, service: l.service, quantity: qty, priceMicro: price, sumMilli: sum, priceDecimals: 2, note: null });
        continue;
      }
      const m = METERED[l.service];
      if (!m) {
        total = null;
        issues.push({ tone: "warn", text: `„${l.name}“: bendrai eilutei nežinomas skaičiavimas — nurodykite kiekį ir kainą` });
        lines.push({ name: l.name, unitLabel: l.unitLabel, service: l.service, quantity: null, priceMicro: null, sumMilli: null, priceDecimals: 2, note: null });
        continue;
      }
      const price = tariff?.[m.tariff] ?? null;
      const c = consumption(m.field);
      const note = c.from !== undefined && c.to !== undefined && (m.field === "coldWater" || m.field === "hotWater") ? `nuo ${fmtReading(c.from)} iki ${fmtReading(c.to)}` : null;
      if (c.qty === null) {
        total = null;
        issues.push({ tone: "warn", text: `Trūksta ${m.label} suvartojimo (${c.why})` });
      } else if (c.qty < 0) {
        total = null;
        issues.push({ tone: "err", text: `Anomalija: neigiamas ${m.label} suvartojimas (${c.qty})` });
      }
      if (!price) {
        total = null;
        issues.push({ tone: "warn", text: `Nėra ${year}-${String(month).padStart(2, "0")} ${m.label} kainos (Tarifai)` });
      }
      const sum = c.qty !== null && c.qty >= 0 && price ? cents((c.qty * price) / 1000) : null;
      if (total !== null && sum !== null) total += sum;
      lines.push({ name: l.name, unitLabel: l.unitLabel, service: l.service, quantity: c.qty, priceMicro: price, sumMilli: sum, priceDecimals: m.decimals, note });
    }
    if (u.serviceLines.length === 0) {
      total = null;
      issues.push({ tone: "warn", text: "Butui nenurodytos sąskaitos eilutės" });
    }
    if (reading && reading.status === "DRAFT" && u.serviceLines.some((l) => l.kind === "COMMON" && l.service !== "METER_FEE")) {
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
      existing: existing
        ? {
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
            version: String(existing.updatedAt.getTime()),
          }
        : null,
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
