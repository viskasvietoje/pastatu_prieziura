import { notFound } from "next/navigation";
import { requireUser } from "@/lib/current-user";
import { requireBuilding } from "@/lib/building-guard";
import { prisma } from "@/lib/prisma";
import { BuildingHeader } from "@/components/building-header";
import { lastFinalMonth } from "@/lib/tariffs/sync";
import { electricityPriceMicro, type ElectricityInputs } from "@/lib/tariffs/electricity";
import { commonElectricityMethod, type CommonElectricityInputs } from "@/lib/tariffs/common-electricity";
import { TariffsView, type TariffRow } from "./tariffs-view";

/** Tariffs are kept from this month on (the Buh sheet history starts here). */
const FIRST = { year: 2025, month: 1 };

export default async function TariffsPage({ params }: { params: Promise<{ buildingId: string }> }) {
  const { buildingId } = await params;
  const user = await requireUser();
  if (!user.permissions.canViewFinance && !user.permissions.canManageTariffs) notFound();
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
      note: t?.note ?? null,
      electricity: bills.get(k) ?? null,
      preliminary: k === current,
    });
  }

  return (
    <>
      <BuildingHeader name={building.name} logoDataUrl={building.logoDataUrl} subtitle={`${building.address}, ${building.city}`} />
      <TariffsView buildingId={buildingId} rows={rows} canEdit={user.permissions.canManageTariffs} />
    </>
  );
}
