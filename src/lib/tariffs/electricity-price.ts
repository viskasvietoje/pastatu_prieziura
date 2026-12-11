import { prisma } from "@/lib/prisma";
import { electricityPriceMicro, type ElectricityInputs } from "@/lib/tariffs/electricity";

/**
 * The electricity price's inputs per month (key year*12+month-1), from the ESO
 * and Enefit invoices: the main buyer's, summed when a month has several, and
 * those of the companies counted in (Company.supplierInPrice — UAB Osas), which
 * also switch the price to „all amounts ÷ the kWh“ (the ESO invoices' kWh, else Enefit's).
 */
export async function electricityBills(buildingId: string, period?: { year: number; month: number }) {
  const counted = await prisma.company.findMany({ where: { buildingId, supplierInPrice: true }, select: { id: true } });
  const sumAll = counted.length > 0;
  const invoices = await prisma.supplierInvoice.findMany({
    where: { buildingId, ...period, buyer: { in: ["", ...counted.map((c) => c.id)] }, supplier: { in: ["ESO", "ENEFIT"] } },
  });
  const add = (a: number | null | undefined, v: number | null) => (v === null ? (a ?? null) : (a ?? 0) + v);
  const bills = new Map<number, ElectricityInputs>();
  for (const i of invoices) {
    const k = i.year * 12 + i.month - 1;
    const b = bills.get(k) ?? { esoNetMilli: null, powerFeeNetMilli: null, supplierNetMilli: null, kwh: null, ...(sumAll ? { sumAll, esoKwh: null, supplierKwh: null } : {}) };
    bills.set(k, b);
    if (i.supplier === "ESO") {
      b.esoNetMilli = add(b.esoNetMilli, i.netMilli);
      b.powerFeeNetMilli = add(b.powerFeeNetMilli, i.powerFeeNetMilli);
      if (sumAll) b.esoKwh = add(b.esoKwh, i.kwh);
      else b.kwh = add(b.kwh, i.kwh);
    } else {
      b.supplierNetMilli = add(b.supplierNetMilli, i.netMilli);
      if (sumAll) b.supplierKwh = add(b.supplierKwh, i.kwh);
    }
  }
  // ESO and Enefit bill the same energy: its kWh once — ESO's, else Enefit's.
  if (sumAll) for (const b of bills.values()) b.kwh = b.esoKwh ?? b.supplierKwh ?? null;
  return bills;
}

/** The month's ESO and Enefit invoices → the inputs of the electricity price. */
export async function electricityInputs(buildingId: string, year: number, month: number): Promise<ElectricityInputs> {
  const bill = (await electricityBills(buildingId, { year, month })).get(year * 12 + month - 1) ?? {
    esoNetMilli: null,
    powerFeeNetMilli: null,
    supplierNetMilli: null,
    kwh: null,
  };
  if (bill.kwh === null && !bill.sumAll) {
    const split = await prisma.electricityMonth.findUnique({ where: { buildingId_year_month: { buildingId, year, month } } });
    if (split && (split.apartmentsKwh !== null || split.commonKwh !== null)) bill.kwh = (split.apartmentsKwh ?? 0) + (split.commonKwh ?? 0);
  }
  return bill;
}

/**
 * Works the month's electricity price out from the invoices and stores it while
 * the month has none. A stored price is never replaced: apartments were billed
 * with it (change it by hand in Tarifai if needed).
 */
export async function recomputeElectricityPrice(buildingId: string, year: number, month: number) {
  const inputs = await electricityInputs(buildingId, year, month);
  const priceMicro = electricityPriceMicro(inputs);
  const where = { buildingId_year_month: { buildingId, year, month } };
  const stored = (await prisma.tariffMonth.findUnique({ where }))?.electricityMicro ?? null;
  const written = priceMicro !== null && stored === null;
  if (written) {
    await prisma.tariffMonth.upsert({
      where,
      create: { buildingId, year, month, electricityMicro: priceMicro },
      update: { electricityMicro: priceMicro },
    });
  }
  return { inputs, priceMicro, stored, written };
}

/** The outcome as a sentence for the user. */
export function priceSentence(ym: string, r: Awaited<ReturnType<typeof recomputeElectricityPrice>>): string {
  const f = (m: number) => (m / 1e6).toFixed(3);
  if (r.priceMicro === null) {
    if (r.inputs.esoNetMilli === null) return "Elektros tarifui dar trūksta ESO sąskaitos.";
    if (r.inputs.supplierNetMilli === null) return "Elektros tarifui dar trūksta Enefit sąskaitos.";
    return "Elektros tarifui trūksta kWh kiekio.";
  }
  if (r.written) return `Elektros tarifas ${ym}: ${f(r.priceMicro)} €/kWh be PVM.`;
  if (r.stored === r.priceMicro) return `Elektros tarifas ${ym}: ${f(r.priceMicro)} €/kWh be PVM (sutampa su įrašytu).`;
  return `Elektros tarifas ${ym} jau įrašytas ${f(r.stored!)} €/kWh — paliktas (iš sąskaitų gautųsi ${f(r.priceMicro)}; pakeisti galima Tarifų lange).`;
}

/**
 * Stores the power charge (galios dedamoji) of the common meters — stairwells,
 * parking: the CommonMeters with an ESO object number — from an ESO statement.
 * It is not in the electricity price, so the common electricity carries it.
 * Returns the sum without VAT, or null when none of the meters is on the statement.
 */
export async function storeCommonPowerFee(
  buildingId: string,
  year: number,
  month: number,
  fees: Array<{ objectNr: string; netMilli: number }>
): Promise<number | null> {
  const meters = await prisma.commonMeter.findMany({ where: { buildingId, esoObjectNumber: { not: null } } });
  const objects = new Set(meters.map((m) => m.esoObjectNumber!.trim()));
  const mine = fees.filter((f) => objects.has(f.objectNr));
  if (mine.length === 0) return null;
  const sum = mine.reduce((s, f) => s + f.netMilli, 0);
  await prisma.electricityMonth.upsert({
    where: { buildingId_year_month: { buildingId, year, month } },
    create: { buildingId, year, month, commonPowerFeeNetMilli: sum, note: "Iš ESO išklotinės" },
    update: { commonPowerFeeNetMilli: sum },
  });
  return sum;
}
