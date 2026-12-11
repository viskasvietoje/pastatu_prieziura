import type { Prisma } from "@prisma/client";

/**
 * The companies that write invoices in a building: its own (Monopolio Namai —
 * UAB Ka29 and UAB Romvista; Fontanų Namai — its own UAB Romvista, with other
 * details, series and recipients) and any without a building (all of them).
 */
export function buildingCompanies(organizationId: string, buildingId: string): Prisma.CompanyWhereInput {
  return { organizationId, OR: [{ buildingId: null }, { buildingId }], NOT: BUYER_ONLY };
}

/** A company that only receives suppliers' invoices (UAB Osas): no series, no rent — not in Sąskaitos, Finansai… */
export const BUYER_ONLY: Prisma.CompanyWhereInput = { supplierBuyer: true, seriesRented: null, seriesSold: null, rentEnabled: false };

/**
 * The companies whose suppliers' invoices Tiekėjai shows apart, in tab order:
 * the first is the building's main buyer (its invoices are kept with buyer "").
 */
export function supplierBuyers(organizationId: string, buildingId: string) {
  return {
    where: { organizationId, buildingId, supplierBuyer: true },
    select: { id: true, name: true, legalCode: true, vatCode: true },
    orderBy: [{ sortOrder: "asc" as const }, { name: "asc" as const }],
  };
}
