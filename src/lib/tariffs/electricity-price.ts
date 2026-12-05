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

/** Works the month's electricity price out again; stores it when both invoices are in. */
export async function recomputeElectricityPrice(buildingId: string, year: number, month: number) {
  const inputs = await electricityInputs(buildingId, year, month);
  const priceMicro = electricityPriceMicro(inputs);
  if (priceMicro !== null) {
    await prisma.tariffMonth.upsert({
      where: { buildingId_year_month: { buildingId, year, month } },
      create: { buildingId, year, month, electricityMicro: priceMicro },
      update: { electricityMicro: priceMicro },
    });
  }
  return { inputs, priceMicro };
}
