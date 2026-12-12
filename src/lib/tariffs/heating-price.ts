import { prisma } from "@/lib/prisma";
import { heatingPriceMicro, type HeatingInputs } from "@/lib/tariffs/heating";

const fold = (s: string | null) => (s ?? "").normalize("NFD").replace(/\p{M}/gu, "").replace(/[^a-z0-9]/gi, "").toLowerCase();

/** A building's companies bill the flats' heat from the Miesto gijos invoice (UAB E47's „šildymas“). */
async function heatFromInvoice(organizationId: string, buildingId: string) {
  return (
    (await prisma.companyService.count({
      where: { service: "HEATING", fromHeatInvoice: true, active: true, company: { organizationId, OR: [{ buildingId }, { buildingId: null }] } },
    })) > 0
  );
}

/**
 * Whose Miesto gijos invoices give the building's heating price, or null when it
 * takes the published one (Monopolio Namai):
 * - a building whose companies bill the heat from the invoice: its own;
 * - a building with no Miesto gijos invoices of its own (Burbiškės): those of the
 *   building above whose main buyer is one of its companies (UAB E47 gets one
 *   invoice for all its objects).
 */
export async function heatInvoiceSources(organizationId: string, buildingId: string): Promise<{ ids: string[]; sourceName: string | null } | null> {
  if (await heatFromInvoice(organizationId, buildingId)) return { ids: [buildingId], sourceName: null };
  if (await prisma.supplierInvoice.count({ where: { buildingId, supplier: "MIESTO_GIJOS" } })) return null;
  const mine = await prisma.company.findMany({
    where: { organizationId, OR: [{ buildingId }, { buildingId: null }] },
    select: { legalCode: true, name: true },
  });
  const codes = new Set(mine.map((c) => fold(c.legalCode)).filter(Boolean));
  const names = new Set(mine.map((c) => fold(c.name)).filter(Boolean));
  const others = await prisma.building.findMany({
    where: { organizationId, id: { not: buildingId }, supplierInvoices: { some: { supplier: "MIESTO_GIJOS", buyer: "" } } },
    select: { id: true, name: true },
  });
  const ids: string[] = [];
  let sourceName: string | null = null;
  for (const b of others) {
    if (!(await heatFromInvoice(organizationId, b.id))) continue;
    const buyer = await prisma.company.findFirst({
      where: { organizationId, buildingId: b.id, supplierBuyer: true },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      select: { legalCode: true, name: true },
    });
    if (!buyer) continue;
    if ((buyer.legalCode && codes.has(fold(buyer.legalCode))) || names.has(fold(buyer.name))) {
      ids.push(b.id);
      sourceName ??= b.name;
    }
  }
  return ids.length ? { ids, sourceName } : null;
}

/** The heating price's inputs per month (key year*12+month-1) from the sources' Miesto gijos invoices. */
export async function heatingBills(sources: { ids: string[]; sourceName: string | null }, period?: { year: number; month: number }) {
  const invoices = await prisma.supplierInvoice.findMany({
    where: { buildingId: { in: sources.ids }, supplier: "MIESTO_GIJOS", buyer: "", ...period },
    orderBy: { createdAt: "asc" },
  });
  const bills = new Map<number, HeatingInputs>();
  const seen = new Set<string>();
  for (const i of invoices) {
    // The same invoice kept in two of the buildings counts once.
    if (i.number && seen.has(i.number)) continue;
    if (i.number) seen.add(i.number);
    const k = i.year * 12 + i.month - 1;
    const b = bills.get(k) ?? { heatNetMilli: 0, kwh: 0, invoices: 0, credits: 0, sourceName: sources.sourceName };
    bills.set(k, b);
    b.invoices++;
    if (i.netMilli < 0) b.credits++;
    b.heatNetMilli = b.heatNetMilli === null || i.heatNetMilli === null ? null : b.heatNetMilli + i.heatNetMilli;
    b.kwh = (b.kwh ?? 0) + (i.quantity ?? 0);
  }
  for (const b of bills.values()) if (b.kwh !== null) b.kwh = Math.round(b.kwh * 1000) / 1000;
  return bills;
}

/** The building takes its heating price from Miesto gijos invoices (not the published price). */
export async function usesInvoiceHeating(buildingId: string) {
  const b = await prisma.building.findUnique({ where: { id: buildingId }, select: { organizationId: true } });
  return b ? (await heatInvoiceSources(b.organizationId, buildingId)) !== null : false;
}

/**
 * After a Miesto gijos invoice is stored in `uploadedIn`: the month's heating price
 * of every building that takes it from there, stored unless the month's apartment
 * invoices are already written (they were billed with the stored price). Returns
 * a sentence for each.
 */
export async function recomputeHeatingPrices(organizationId: string, uploadedIn: string, year: number, month: number): Promise<string[]> {
  const buildings = await prisma.building.findMany({ where: { organizationId }, select: { id: true, name: true } });
  const out: string[] = [];
  const ym = `${year}-${String(month).padStart(2, "0")}`;
  const f = (m: number) => (m / 1e6).toFixed(4).replace(".", ",");
  for (const b of buildings) {
    const sources = await heatInvoiceSources(organizationId, b.id);
    if (!sources?.ids.includes(uploadedIn)) continue;
    const inputs = (await heatingBills(sources, { year, month })).get(year * 12 + month - 1);
    const price = inputs ? heatingPriceMicro(inputs) : null;
    const who = buildings.length > 1 && b.id !== uploadedIn ? ` (${b.name})` : "";
    if (price === null) {
      out.push(`Šildymo tarifo${who} ${ym} apskaičiuoti nepavyko: trūksta šilumos kWh ar sumų.`);
      continue;
    }
    const where = { buildingId_year_month: { buildingId: b.id, year, month } };
    const stored = (await prisma.tariffMonth.findUnique({ where }))?.heatingMicro ?? null;
    if (stored === price) {
      out.push(`Šildymo tarifas${who} ${ym}: ${f(price)} €/kWh be PVM (sutampa su įrašytu).`);
      continue;
    }
    const written = await prisma.invoice.count({ where: { buildingId: b.id, year, month } });
    if (stored !== null && written > 0) {
      out.push(`Šildymo tarifas${who} ${ym} paliktas ${f(stored)} €/kWh — sąskaitos už mėnesį jau išrašytos (iš Miesto gijų gautųsi ${f(price)}; pakeisti galima Tarifų lange).`);
      continue;
    }
    await prisma.tariffMonth.upsert({ where, create: { buildingId: b.id, year, month, heatingMicro: price }, update: { heatingMicro: price } });
    out.push(`Šildymo tarifas${who} ${ym}: ${f(price)} €/kWh be PVM${stored !== null ? ` (buvo ${f(stored)})` : ""}.`);
  }
  return out;
}
