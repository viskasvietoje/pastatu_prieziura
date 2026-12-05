import { prisma } from "@/lib/prisma";
import { electricityPriceMicro, type ElectricityInputs } from "@/lib/tariffs/electricity";

/** The month's ESO and Enefit invoices → the inputs of the electricity price. */
export async function electricityInputs(buildingId: string, year: number, month: number): Promise<ElectricityInputs> {
  const invoices = await prisma.supplierInvoice.findMany({
    where: { buildingId, year, month, supplier: { in: ["ESO", "ENEFIT"] } },
  });
  const eso = invoices.find((i) => i.supplier === "ESO");
  const enefit = invoices.find((i) => i.supplier === "ENEFIT");
  let kwh = eso?.kwh ?? null;
  if (kwh === null) {
    const split = await prisma.electricityMonth.findUnique({ where: { buildingId_year_month: { buildingId, year, month } } });
    if (split && (split.apartmentsKwh !== null || split.commonKwh !== null)) kwh = (split.apartmentsKwh ?? 0) + (split.commonKwh ?? 0);
  }
  return {
    esoNetMilli: eso?.netMilli ?? null,
    powerFeeNetMilli: eso?.powerFeeNetMilli ?? null,
    supplierNetMilli: enefit?.netMilli ?? null,
    kwh,
  };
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
