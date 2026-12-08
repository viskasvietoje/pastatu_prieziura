import { notFound } from "next/navigation";
import { buildingCompanies } from "@/lib/companies";
import { requireUser } from "@/lib/current-user";
import { requireBuilding } from "@/lib/building-guard";
import { prisma } from "@/lib/prisma";
import { BuildingHeader } from "@/components/building-header";
import { lastFinalMonth } from "@/lib/tariffs/sync";
import { electricityPriceMicro, type ElectricityInputs } from "@/lib/tariffs/electricity";
import { invoicedFor } from "@/lib/unit-invoicing";
import type { CommonHeatingInputs } from "@/lib/tariffs/common-heating";
import { commonElectricityMethod, type CommonElectricityInputs } from "@/lib/tariffs/common-electricity";
import { TARIFF_COLUMN } from "@/lib/invoicing/compute";
import { sectionOf } from "@/lib/sections";
import { todayVilnius } from "@/lib/invoicing/issue";
import { TariffsView, type TariffRow, type ServicePrice, type ExtraLine } from "./tariffs-view";

const INVOICING = { issueInvoice: true, invoiceFromYear: true, invoiceFromMonth: true, invoiceToYear: true, invoiceToMonth: true } as const;

/** Tariffs are kept from this month on (the Buh sheet history starts here). */
const FIRST = { year: 2025, month: 1 };

export default async function TariffsPage({
  params,
  searchParams,
}: {
  params: Promise<{ buildingId: string }>;
  searchParams: Promise<{ company?: string }>;
}) {
  const { buildingId } = await params;
  const { company: companyParam } = await searchParams;
  const user = await requireUser();
  if (!user.permissions.canViewTariffs) notFound();
  const building = await requireBuilding(user, buildingId);

  const stored = await prisma.tariffMonth.findMany({ where: { buildingId } });
  // The electricity price's inputs, from the month's ESO and Enefit invoices.
  const bills = new Map<number, ElectricityInputs>();
  const bill = (k: number) => {
    if (!bills.has(k)) bills.set(k, { esoNetMilli: null, powerFeeNetMilli: null, supplierNetMilli: null, kwh: null });
    return bills.get(k)!;
  };
  for (const i of await prisma.supplierInvoice.findMany({ where: { buildingId, supplier: { in: ["ESO", "ENEFIT"] } } })) {
    const b = bill(i.year * 12 + i.month - 1);
    if (i.supplier === "ESO") Object.assign(b, { esoNetMilli: i.netMilli, powerFeeNetMilli: i.powerFeeNetMilli, kwh: i.kwh ?? b.kwh });
    else b.supplierNetMilli = i.netMilli;
  }
  // Common kWh (all − apartments), as the sheet's row 26 takes it; the stairwell and
  // parking meters' consumption when the split is not in.
  const commonKwh = new Map<number, number>();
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
  for (const [k, s] of fromMeters) if (s.meters === meters.length) commonKwh.set(k, Math.round(s.kwh));
  const commonFee = new Map<number, number>();
  for (const e of await prisma.electricityMonth.findMany({ where: { buildingId } })) {
    if (e.commonKwh !== null) commonKwh.set(e.year * 12 + e.month - 1, e.commonKwh);
    if (e.commonPowerFeeNetMilli !== null) commonFee.set(e.year * 12 + e.month - 1, e.commonPowerFeeNetMilli);
    const b = bills.get(e.year * 12 + e.month - 1);
    if (b && b.kwh === null && (e.apartmentsKwh !== null || e.commonKwh !== null)) b.kwh = (e.apartmentsKwh ?? 0) + (e.commonKwh ?? 0);
  }
  const byKey = new Map(stored.map((t) => [t.year * 12 + t.month - 1, t]));
  const last = lastFinalMonth();
  const current = last.year * 12 + last.month; // the month after the last final one
  const first = Math.min(FIRST.year * 12 + FIRST.month - 1, ...stored.map((t) => t.year * 12 + t.month - 1));

  const ymOf = (k: number) => `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, "0")}`;
  /** The price apartments were billed that month, else the one worked out from its invoices. */
  const priceOf = (k: number) => byKey.get(k)?.electricityMicro ?? (bills.has(k) ? electricityPriceMicro(bills.get(k)!) : null);
  const commonOf = (k: number): CommonElectricityInputs => {
    const { priceKey, withPowerFee } = commonElectricityMethod(k);
    return {
      commonKwh: commonKwh.get(k) ?? null,
      priceMicro: priceOf(priceKey),
      priceMonth: ymOf(priceKey),
      withPowerFee,
      powerFeeNetMilli: commonFee.get(k) ?? null,
      area: building.totalArea,
    };
  };

  // Common heating: the Miesto gijos invoice less the apartments' own heating.
  const heatInvoices = new Map(
    (await prisma.supplierInvoice.findMany({ where: { buildingId, supplier: "MIESTO_GIJOS" } })).map((i) => [i.year * 12 + i.month - 1, i.netMilli])
  );
  const heatBilled = new Map<number, { milli: number; invoices: number; lines: number }>();
  const isHeating = (l: { service: string | null; name: string }) =>
    l.service === "HEATING" || (/šild|sild/i.test(l.name) && !/bendr/i.test(l.name));
  // The apartments' own heating is billed by the utilities company (the first one, UAB Ka29).
  const utilities = await prisma.company.findFirst({
    where: buildingCompanies(user.organizationId, buildingId),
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
  const heatingOf = (k: number): CommonHeatingInputs => ({
    supplierNetMilli: heatInvoices.get(k) ?? null,
    apartmentsMilli: heatBilled.get(k)?.milli ?? 0,
    invoices: heatBilled.get(k)?.invoices ?? 0,
    heatingLines: heatBilled.get(k)?.lines ?? 0,
    area: building.totalArea,
  });

  // Each company bills its own services: its monthly tariff columns and its fixed prices.
  const companies = await prisma.company.findMany({
    where: buildingCompanies(user.organizationId, buildingId),
    select: { id: true, name: true, services: { where: { active: true }, orderBy: { sortOrder: "asc" } } },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
  const company = companies.find((c) => c.id === companyParam) ?? companies[0];
  const columns = company?.services.length
    ? company.services.flatMap((s) => (s.priceMicro === null && TARIFF_COLUMN[s.service] ? [TARIFF_COLUMN[s.service]!] : []))
    : null;
  const services: ServicePrice[] = (company?.services ?? []).map((s) => ({
    id: s.id,
    name: s.name,
    unitLabel: s.unitLabel,
    basis: s.basis,
    scope: s.scope,
    priceMicro: s.priceMicro,
    tariffColumn: s.priceMicro === null ? (TARIFF_COLUMN[s.service] ?? null) : null,
  }));

  // Extra lines (Tarifai → „+“) and what they can be given to.
  const [extraRows, unitRows] = await Promise.all([
    company
      ? prisma.extraCharge.findMany({
          where: { buildingId, companyId: company.id },
          include: { unit: { select: { projectNumber: true, number: true } } },
          orderBy: [{ toMonth: "desc" }, { createdAt: "desc" }],
        })
      : Promise.resolve([]),
    prisma.unit.findMany({ where: { buildingId, meterOfUnitId: null }, select: { id: true, projectNumber: true, number: true } }),
  ]);
  const extras: ExtraLine[] = extraRows.map((x) => ({
    id: x.id,
    name: x.name,
    basis: x.basis === "AREA" ? "AREA" : "MONTHLY",
    priceMicro: x.priceMicro,
    target: x.target,
    whom: x.target === "ALL" ? "Visiems butams" : x.target === "SECTION" ? `${x.section} korpusas` : `Butas ${x.unit?.projectNumber ?? x.unit?.number ?? "—"}`,
    fromMonth: x.fromMonth,
    toMonth: x.toMonth,
    createdByName: x.createdByName,
  }));
  const natural = (a: string, b: string) => a.localeCompare(b, "lt", { numeric: true, sensitivity: "base" });
  const unitOptions = unitRows
    .map((u) => ({ id: u.id, label: u.projectNumber ?? u.number }))
    .sort((a, b) => natural(a.label, b.label));
  const sections = [...new Set(unitRows.map((u) => sectionOf(u.projectNumber)).filter((x): x is string => !!x))].sort(natural);
  // Invoices are written for the month just gone.
  const today = todayVilnius();
  const prevKey = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 2;

  const rows: TariffRow[] = [];
  for (let k = current; k >= first; k--) {
    const t = byKey.get(k);
    rows.push({
      year: Math.floor(k / 12),
      month: (k % 12) + 1,
      heatingMicro: t?.heatingMicro ?? null,
      hotWaterMicro: t?.hotWaterMicro ?? null,
      coldWaterMicro: t?.coldWaterMicro ?? null,
      meterFeeMicro: t?.meterFeeMicro ?? null,
      electricityMicro: t?.electricityMicro ?? null,
      commonElectricityMicro: t?.commonElectricityMicro ?? null,
      common: commonOf(k),
      commonHeatingMicro: t?.commonHeatingMicro ?? null,
      heating: heatingOf(k),
      note: t?.note ?? null,
      electricity: bills.get(k) ?? null,
      preliminary: k === current,
    });
  }

  return (
    <>
      <BuildingHeader name={building.name} logoDataUrl={building.logoDataUrl} subtitle={`${building.address}, ${building.city}`} />
      <TariffsView
        key={company?.id}
        buildingId={buildingId}
        companies={companies.map((c) => ({ id: c.id, name: c.name }))}
        companyId={company?.id ?? null}
        columns={columns}
        services={services}
        extras={extras}
        unitOptions={unitOptions}
        sections={sections}
        defaultMonth={ymOf(prevKey)}
        rows={rows}
        canEdit={user.permissions.canManageTariffs}
      />
    </>
  );
}
