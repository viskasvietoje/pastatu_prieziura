import { prisma } from "@/lib/prisma";
import { heatingPriceEur, hotWaterPriceEur } from "@/lib/tariffs/miestogijos";
import { vilniausVandenys } from "@/lib/tariffs/vilniaus-vandenys";
import { usesInvoiceHeating } from "@/lib/tariffs/heating-price";

const micro = (eur: number) => Math.round(Number((eur * 1_000_000).toPrecision(12)));

export type ExternalPrices = {
  heatingMicro: number;
  hotWaterMicro: number;
  coldWaterMicro: number | null;
  meterFeeMicro: number | null;
};

/** One month's prices from Miesto gijos (heating, hot water) and Vilniaus vandenys. */
export async function externalPrices(year: number, month: number): Promise<ExternalPrices> {
  const [heating, hotWater] = await Promise.all([heatingPriceEur(year, month), hotWaterPriceEur(year, month)]);
  const vv = vilniausVandenys(year, month);
  return {
    heatingMicro: micro(heating),
    hotWaterMicro: micro(hotWater),
    coldWaterMicro: vv?.coldWaterMicro ?? null,
    meterFeeMicro: vv?.meterFeeMicro ?? null,
  };
}

/**
 * Writes the external prices into the building's month. Electricity, the heating
 * price worked out from the invoices, and any price the external sources do not
 * know, stay as they were.
 */
export async function saveExternalPrices(buildingId: string, year: number, month: number, p: ExternalPrices) {
  // A building whose heating price comes from its Miesto gijos invoices (UAB E47) keeps it.
  const ownHeating = await usesInvoiceHeating(buildingId);
  const data = {
    ...(ownHeating ? {} : { heatingMicro: p.heatingMicro }),
    hotWaterMicro: p.hotWaterMicro,
    ...(p.coldWaterMicro !== null ? { coldWaterMicro: p.coldWaterMicro } : {}),
    ...(p.meterFeeMicro !== null ? { meterFeeMicro: p.meterFeeMicro } : {}),
  };
  return prisma.tariffMonth.upsert({
    where: { buildingId_year_month: { buildingId, year, month } },
    create: { buildingId, year, month, ...data },
    update: data,
  });
}

/** The last month whose Miesto gijos price is final (the previous calendar month, Vilnius time). */
export function lastFinalMonth(now = new Date()) {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Vilnius", year: "numeric", month: "2-digit" }).formatToParts(now);
  const y = Number(p.find((x) => x.type === "year")!.value);
  const m = Number(p.find((x) => x.type === "month")!.value);
  return m === 1 ? { year: y - 1, month: 12 } : { year: y, month: m - 1 };
}
