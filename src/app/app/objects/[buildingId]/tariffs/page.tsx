import { notFound } from "next/navigation";
import { buildingCompanies } from "@/lib/companies";
import { requireUser } from "@/lib/current-user";
import { requireBuilding } from "@/lib/building-guard";
import { prisma } from "@/lib/prisma";
import { BuildingHeader } from "@/components/building-header";
import { lastFinalMonth } from "@/lib/tariffs/sync";
import { commonTariffInputs, settleCommonTariffsIfDone } from "@/lib/tariffs/common-month";
import { heatInvoiceSources, heatingBills } from "@/lib/tariffs/heating-price";
import { TARIFF_COLUMN } from "@/lib/invoicing/compute";
import { sectionOf } from "@/lib/sections";
import { todayVilnius } from "@/lib/invoicing/issue";
import { TariffsView, type TariffRow, type ServicePrice, type ExtraLine } from "./tariffs-view";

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

  // The month just gone: its common tariffs take effect once the utilities invoices are all written.
  const gone = todayVilnius();
  const goneKey = Number(gone.slice(0, 4)) * 12 + Number(gone.slice(5, 7)) - 2;
  await settleCommonTariffsIfDone(user, buildingId, Math.floor(goneKey / 12), (goneKey % 12) + 1);
  const { stored, bills, byKey, commonOf, heatingOf } = await commonTariffInputs(user.organizationId, buildingId, building.totalArea);
  // UAB E47's buildings: the heating price from the Miesto gijos invoices.
  const heatSources = await heatInvoiceSources(user.organizationId, buildingId);
  const heatBills = heatSources ? await heatingBills(heatSources) : null;
  const ymOf = (k: number) => `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, "0")}`;
  const last = lastFinalMonth();
  const current = last.year * 12 + last.month; // the month after the last final one
  const first = Math.min(FIRST.year * 12 + FIRST.month - 1, ...stored.map((t) => t.year * 12 + t.month - 1));

  // Each company bills its own services: its monthly tariff columns and its fixed prices.
  const companies = await prisma.company.findMany({
    where: buildingCompanies(user.organizationId, buildingId),
    select: { id: true, name: true, legalCode: true, services: { where: { active: true }, orderBy: { sortOrder: "asc" } } },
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
      heatingInvoices: heatBills ? (heatBills.get(k) ?? { heatNetMilli: null, kwh: null, invoices: 0, credits: 0, sourceName: heatSources!.sourceName }) : null,
      preliminary: k === current,
    });
  }

  return (
    <>
      <BuildingHeader name={building.name} logoDataUrl={building.logoDataUrl} subtitle={`${building.address}, ${building.city}`} />
      <TariffsView
        key={company?.id}
        buildingId={buildingId}
        companies={companies.map((c) => ({ id: c.id, name: c.name, code: c.legalCode }))}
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
