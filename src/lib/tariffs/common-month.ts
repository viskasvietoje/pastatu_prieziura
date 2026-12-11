import { buildingCompanies } from "@/lib/companies";
import { prisma } from "@/lib/prisma";
import { electricityPriceMicro, type ElectricityInputs } from "@/lib/tariffs/electricity";
import { invoicedFor } from "@/lib/unit-invoicing";
import { COMMON_HEATING_NEW_FROM, commonHeatingMicro, type CommonHeatingInputs } from "@/lib/tariffs/common-heating";
import { commonElectricityMethod, commonElectricityMicro, type CommonElectricityInputs } from "@/lib/tariffs/common-electricity";
import { logAction } from "@/lib/audit";
import { COMPANY_INVOICE_FIELDS, computeDrafts } from "@/lib/invoicing/compute";

const INVOICING = { issueInvoice: true, invoiceFromYear: true, invoiceFromMonth: true, invoiceToYear: true, invoiceToMonth: true } as const;

/**
 * A building's stored tariffs and what the common electricity and heating per m²
 * work out to each month (keys: year × 12 + month − 1), from the supplier
 * invoices, the common meters and the utilities company's written invoices.
 */
export async function commonTariffInputs(organizationId: string, buildingId: string, totalArea: number | null) {
  const stored = await prisma.tariffMonth.findMany({ where: { buildingId } });
  // The electricity price's inputs, from the month's ESO and Enefit invoices.
  const bills = new Map<number, ElectricityInputs>();
  const bill = (k: number) => {
    if (!bills.has(k)) bills.set(k, { esoNetMilli: null, powerFeeNetMilli: null, supplierNetMilli: null, kwh: null });
    return bills.get(k)!;
  };
  for (const i of await prisma.supplierInvoice.findMany({ where: { buildingId, buyer: "", supplier: { in: ["ESO", "ENEFIT"] } } })) {
    const b = bill(i.year * 12 + i.month - 1);
    // Several invoices of a month (UAB E47 gets two from ESO) are summed.
    const add = (a: number | null, v: number | null) => (v === null ? a : (a ?? 0) + v);
    if (i.supplier === "ESO")
      Object.assign(b, { esoNetMilli: add(b.esoNetMilli, i.netMilli), powerFeeNetMilli: add(b.powerFeeNetMilli, i.powerFeeNetMilli), kwh: add(b.kwh, i.kwh) });
    else b.supplierNetMilli = add(b.supplierNetMilli, i.netMilli);
  }
  // Common kWh. Until 2026-10: all − apartments, as the sheet's row 26 took it (the
  // stairwell and parking meters' consumption when the split is not in). From 2026-11:
  // only the stairwell and parking meters (A + B + C + parking) — the developer's
  // apartments and construction supply are not the residents' to pay.
  const commonKwh = new Map<number, number>();
  const metersKwh = new Map<number, number>();
  const meters = await prisma.commonMeter.findMany({ where: { buildingId }, include: { readings: true } });
  const fromMeters = new Map<number, { kwh: number; meters: number }>();
  for (const m of meters) {
    const byKey = new Map(m.readings.map((r) => [r.year * 12 + r.month - 1, r.electricity]));
    for (const [k, v] of byKey) {
      const prev = byKey.get(k - 1);
      if (prev === undefined) continue;
      const s = fromMeters.get(k) ?? { kwh: 0, meters: 0 };
      fromMeters.set(k, { kwh: s.kwh + (v - prev), meters: s.meters + 1 });
    }
  }
  // Only months where every meter has both readings.
  for (const [k, s] of fromMeters) if (s.meters === meters.length) metersKwh.set(k, Math.round(s.kwh));
  for (const [k, v] of metersKwh) commonKwh.set(k, v);
  const commonFee = new Map<number, number>();
  for (const e of await prisma.electricityMonth.findMany({ where: { buildingId } })) {
    if (e.commonKwh !== null) commonKwh.set(e.year * 12 + e.month - 1, e.commonKwh);
    if (e.commonPowerFeeNetMilli !== null) commonFee.set(e.year * 12 + e.month - 1, e.commonPowerFeeNetMilli);
    const b = bills.get(e.year * 12 + e.month - 1);
    if (b && b.kwh === null && (e.apartmentsKwh !== null || e.commonKwh !== null)) b.kwh = (e.apartmentsKwh ?? 0) + (e.commonKwh ?? 0);
  }
  const byKey = new Map(stored.map((t) => [t.year * 12 + t.month - 1, t]));

  const ymOf = (k: number) => `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, "0")}`;
  /** The price apartments were billed that month, else the one worked out from its invoices. */
  const priceOf = (k: number) => byKey.get(k)?.electricityMicro ?? (bills.has(k) ? electricityPriceMicro(bills.get(k)!) : null);
  const commonOf = (k: number): CommonElectricityInputs => {
    const { priceKey, withPowerFee } = commonElectricityMethod(k);
    return {
      commonKwh: (withPowerFee ? metersKwh.get(k) : commonKwh.get(k)) ?? null,
      priceMicro: priceOf(priceKey),
      priceMonth: ymOf(priceKey),
      withPowerFee,
      powerFeeNetMilli: commonFee.get(k) ?? null,
      area: totalArea,
    };
  };

  // Common heating: the Miesto gijos invoice less the apartments' own heating. Until 2026-10
  // by the utilities company's written invoices:
  const heatInvoices = new Map<number, number>();
  for (const i of await prisma.supplierInvoice.findMany({ where: { buildingId, buyer: "", supplier: "MIESTO_GIJOS" } })) {
    const k = i.year * 12 + i.month - 1;
    heatInvoices.set(k, (heatInvoices.get(k) ?? 0) + i.netMilli);
  }
  const heatBilled = new Map<number, { milli: number; invoices: number; lines: number }>();
  const isHeating = (l: { service: string | null; name: string }) =>
    l.service === "HEATING" || (/šild|sild/i.test(l.name) && !/bendr/i.test(l.name));
  // The apartments' own heating is billed by the utilities company (the first one, UAB Ka29).
  const utilities = await prisma.company.findFirst({
    where: buildingCompanies(organizationId, buildingId),
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    select: { id: true },
  });
  for (const inv of await prisma.invoice.findMany({
    where: { buildingId, companyId: utilities?.id, status: { not: "DRAFT" }, unit: { issueInvoice: true } },
    select: { year: true, month: true, unit: { select: INVOICING }, lines: { select: { service: true, name: true, sumMilli: true } } },
  })) {
    // Only units invoiced for that month („Rašoma sąskaita“ nuo … iki …): the apartments actually billed.
    if (!invoicedFor(inv.unit, inv.year, inv.month)) continue;
    const k = inv.year * 12 + inv.month - 1;
    const h = inv.lines.filter(isHeating);
    const b = heatBilled.get(k) ?? { milli: 0, invoices: 0, lines: 0 };
    heatBilled.set(k, { milli: b.milli + h.reduce((sum, l) => sum + l.sumMilli, 0), invoices: b.invoices + 1, lines: b.lines + (h.length ? 1 : 0) });
  }
  // From 2026-11: every apartment's heating by its meter (the developer's too).
  const heatReadings = new Map<string, Map<number, number>>();
  for (const r of await prisma.meterReading.findMany({
    where: { unit: { buildingId }, heating: { not: null } },
    select: { unitId: true, year: true, month: true, heating: true },
  })) {
    if (!heatReadings.has(r.unitId)) heatReadings.set(r.unitId, new Map());
    heatReadings.get(r.unitId)!.set(r.year * 12 + r.month - 1, r.heating!);
  }
  const readingsOf = (k: number) => {
    let qty = 0, units = 0, missing = 0;
    for (const byKey of heatReadings.values()) {
      const prev = byKey.get(k - 1), cur = byKey.get(k);
      if (prev === undefined) continue;
      if (cur === undefined) missing++;
      else {
        qty += cur - prev;
        units++;
      }
    }
    return { qty: Math.round(qty * 1000) / 1000, units, missing };
  };
  const heatingOf = (k: number): CommonHeatingInputs => {
    const r = readingsOf(k);
    return {
      byReadings: k >= COMMON_HEATING_NEW_FROM,
      readingsQty: r.qty,
      readingUnits: r.units,
      missingUnits: r.missing,
      heatingPriceMicro: byKey.get(k)?.heatingMicro ?? null,
      supplierNetMilli: heatInvoices.get(k) ?? null,
      apartmentsMilli: heatBilled.get(k)?.milli ?? 0,
      invoices: heatBilled.get(k)?.invoices ?? 0,
      heatingLines: heatBilled.get(k)?.lines ?? 0,
      area: totalArea,
    };
  };

  return { stored, bills, byKey, commonOf, heatingOf };
}

/**
 * Once the utilities company (the building's first, UAB Ka29) has written the
 * month's invoices, its common electricity and heating per m² are known: store
 * them into the month's tariffs where still empty, so the other company
 * (Romvista) bills with them. A value already there is never replaced.
 */
export async function settleCommonTariffs(
  actor: { id: string; name: string; organizationId: string },
  buildingId: string,
  year: number,
  month: number
) {
  const building = await prisma.building.findUnique({ where: { id: buildingId }, select: { name: true, totalArea: true } });
  if (!building) return;
  const k = year * 12 + month - 1;
  const t = await prisma.tariffMonth.findUnique({ where: { buildingId_year_month: { buildingId, year, month } } });
  if (t?.commonElectricityMicro != null && t?.commonHeatingMicro != null) return;
  const c = await commonTariffInputs(actor.organizationId, buildingId, building.totalArea);
  const data: { commonElectricityMicro?: number; commonHeatingMicro?: number } = {};
  const el = commonElectricityMicro(c.commonOf(k));
  const heat = commonHeatingMicro(c.heatingOf(k));
  if (t?.commonElectricityMicro == null && el !== null) data.commonElectricityMicro = el;
  if (t?.commonHeatingMicro == null && heat !== null) data.commonHeatingMicro = heat;
  if (!Object.keys(data).length) return;
  await prisma.tariffMonth.upsert({
    where: { buildingId_year_month: { buildingId, year, month } },
    create: { buildingId, year, month, ...data },
    update: data,
  });
  const f = (m: number) => (m / 1e6).toFixed(4);
  await logAction(
    actor,
    "tariff.common",
    `${building.name}: ${year}-${String(month).padStart(2, "0")} įrašyti apskaičiuoti tarifai — ${[
      data.commonElectricityMicro !== undefined ? `bendra elektra ${f(data.commonElectricityMicro)} €/m²` : "",
      data.commonHeatingMicro !== undefined ? `bendras šildymas ${f(data.commonHeatingMicro)} €/m²` : "",
    ]
      .filter(Boolean)
      .join(", ")}`,
    { entityType: "building", entityId: buildingId }
  ).catch(() => {});
}

/**
 * Stores the month's common tariffs once the utilities company has written
 * every invoice of the month (nothing left as a draft), when some company of
 * the building bills them and they are still empty. Cheap when there is
 * nothing to do.
 */
export async function settleCommonTariffsIfDone(
  actor: { id: string; name: string; organizationId: string },
  buildingId: string,
  year: number,
  month: number
) {
  const t = await prisma.tariffMonth.findUnique({ where: { buildingId_year_month: { buildingId, year, month } } });
  if (t?.commonElectricityMicro != null && t?.commonHeatingMicro != null) return;
  const billed = await prisma.companyService.count({
    where: { active: true, service: { in: ["COMMON_ELECTRICITY", "COMMON_HEATING"] }, company: buildingCompanies(actor.organizationId, buildingId) },
  });
  if (billed === 0) return;
  const utilities = await prisma.company.findFirst({
    where: buildingCompanies(actor.organizationId, buildingId),
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    select: COMPANY_INVOICE_FIELDS,
  });
  if (!utilities) return;
  const drafts = await computeDrafts("UTILITIES", buildingId, utilities, year, month);
  if (drafts.length === 0 || drafts.some((d) => !d.existing)) return;
  await settleCommonTariffs(actor, buildingId, year, month);
}
