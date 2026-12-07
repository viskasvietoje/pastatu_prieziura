import type { Prisma } from "@prisma/client";

/**
 * The companies that write invoices in a building: its own (Monopolio Namai —
 * UAB Ka29 and UAB Romvista; Fontanų Namai — its own UAB Romvista, with other
 * details, series and recipients) and any without a building (all of them).
 */
export function buildingCompanies(organizationId: string, buildingId: string): Prisma.CompanyWhereInput {
  return { organizationId, OR: [{ buildingId: null }, { buildingId }] };
}
